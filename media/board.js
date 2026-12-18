// @ts-check
const CACHE_TTL_MS = 5 * 60 * 1000;
/** The status strip shows chats active within this window. */
const RECENT_MS = 24 * 3600 * 1000;
/** What the relay cannot enforce in a Codex chat (B2a probe, B2e2), the owner's accepted limits. */
const CODEX_LIMITS = 'Codex chat: chats it creates get full access whatever its own setting; a chat it opens in a new folder waits until you press Trust; '
  + 'the organizer cannot keep its turn open while a background command runs.';

/** @type {any} */
let state;
let unsortedOpen = false;

window.addEventListener('message', e => {
  if (e.data.type === 'board') {
    state = e.data;
    render();
  }
});
// Idle times and statuses move on even when no transcript changes.
setInterval(() => state && render(), 30000);
// Cache countdowns tick in place, without redrawing the board.
setInterval(() => document.querySelectorAll('[data-call-at]').forEach(n => updateCacheChip(/** @type {HTMLElement} */ (n))), 1000);
vscode.postMessage({ type: 'ready' });

function render() {
  const app = document.getElementById('app');
  if (!app) {
    return;
  }
  const root = el('div');
  if (!state.projects.length) {
    const empty = el('div', 'notice');
    empty.append(
      el('p', '', 'No projects to show yet. Add the folders of your projects in Settings, one path per item.'),
      button('Add project folders', () => vscode.postMessage({ type: 'openSettings' })),
    );
    root.append(empty);
    app.replaceChildren(root);
    return;
  }
  const { board } = state;
  root.append(header(board), runningList(board), statusStrip(board));
  if (!board.phases.length && !board.unsorted.length) {
    root.append(el('p', 'muted', 'No chats found for this project.'));
  }
  for (const phase of board.phases) {
    root.append(phaseSection(phase));
  }
  if (board.unsorted.length) {
    const details = el('details', 'unsorted');
    details.open = unsortedOpen;
    details.addEventListener('toggle', () => { unsortedOpen = details.open; });
    details.append(el('summary', '', `Unsorted chats (${board.unsorted.length})`));
    const list = el('div', 'cards');
    const pinned = state.view.pinned.map((/** @type {string} */ id) => board.unsorted.find((/** @type {any} */ c) => c.id === id)).filter(Boolean);
    [...pinned, ...board.unsorted.filter((/** @type {any} */ c) => !pinned.includes(c))]
      .forEach(c => list.append(unsortedCard(c, pinned.includes(c))));
    details.append(list);
    root.append(details);
  }
  app.replaceChildren(root);
}

/** The project to show (its name is the title), its list price, the legend and the tools. */
function header(/** @type {any} */ board) {
  const bar = el('div', 'header');
  const titleRow = el('div', 'title-row');
  const select = /** @type {HTMLSelectElement} */ (el('select', 'project-select'));
  for (const p of state.projects) {
    const option = /** @type {HTMLOptionElement} */ (el('option', '', p.label));
    option.value = p.path;
    option.title = p.path;
    option.selected = p.path === state.selected;
    select.append(option);
  }
  select.title = 'The project to show. Add more in Settings, Agent Organizer, Project Folders.';
  select.addEventListener('change', () => vscode.postMessage({ type: 'project', path: select.value }));
  titleRow.append(select, el('span', 'muted', `≈ ${money(board.costUsd)} at list price`));

  const legend = el('div', 'legend muted');
  legend.append(
    dot('ok'), ` under ${tokens(state.warnTokens)}  `,
    dot('warn'), ` ${tokens(state.warnTokens)}+  `,
    dot('limit'), ` hand over to a fresh chat: director ${tokens(state.limits.director)}+, developer ${tokens(state.limits.developer)}+, auditor ${tokens(state.limits.auditor)}+`,
  );

  const tools = el('div', 'actions');
  const prompt = button('Copy director prompt', () => vscode.postMessage({ type: 'copyDirectorPrompt' }));
  prompt.title = 'Copies the prompt that starts a phase. Paste it into a new chat in this project; the director asks which phase to plan.';
  const setup = button(state.setUp ? 'Update relay files' : 'Set up phase relay', () => vscode.postMessage({ type: 'setupRelay' }));
  setup.title = 'Copies the relay templates and hooks into this project, and lists project rules that conflict with the relay.';
  tools.append(prompt, setup);
  const plan = state.merge?.plan;
  if (state.merge) {
    const merge = button(plan ? `Merge ${plan.branch} at ${plan.commit.slice(0, 7)} into ${plan.target}…` : 'Merge (refused)', () => vscode.postMessage({ type: 'merge' }));
    merge.disabled = !plan;
    merge.title = plan
      ? `The director's proposal (${state.merge.file}). Makes a merge commit on ${plan.target}, after you confirm; nothing is pushed. On a conflict nothing changes and the files are listed.`
        + (plan.later ? ` ${plan.branch} has ${plan.later} later commit(s); they are not part of this merge.` : '')
      : state.merge.refused;
    tools.append(merge);
  }
  bar.append(titleRow, legend, tools);
  const alerts = [];
  if (state.hooks?.state === 'missing' || state.hooks?.state === 'stale') {
    const hooks = el('div', `relay-alert ${state.hooks.state === 'missing' ? 'stop' : 'warn'}`, state.hooks.text);
    hooks.title = "The hooks enforce the relay's hard rules in its chats. A hook that cannot run lets every call through silently.";
    alerts.push(hooks);
  }
  if (state.merge?.refused) {
    alerts.push(el('div', 'relay-alert warn', state.merge.refused));
  }
  bar.append(...alertSections('top', alerts));
  return bar;
}

/** Background runs and timer wake-ups of the last day, with their expected finish; one that needs the owner is an alert. */
function runningList(/** @type {any} */ board) {
  const now = Date.now();
  const rows = [];
  for (const c of liveCards(board)) {
    for (const r of c.runs.filter((/** @type {any} */ r) => now - r.startedAt < RECENT_MS)) {
      const alert = runAlert(r, now);
      const finish = `started ${time(r.startedAt)}, done about ${time(r.startedAt + r.minutes * 60000)} (${r.source} ${r.minutes} min)`;
      rows.push(runRow(c, r.label || r.command, alert ? `${RUN_ALERTS[alert]}; ${finish}` : finish, alert, r.taskId));
    }
    if (c.wakeup && now - c.wakeup.due < RECENT_MS) {
      const alert = timerAlert(c.wakeup, now);
      rows.push(runRow(c, 'Wake-up', alert ? `missed: due ${time(c.wakeup.due)}, and the chat was released` : `due ${time(c.wakeup.due)}`, alert, ''));
    }
  }
  if (!rows.length) {
    return el('span');
  }
  const section = foldable('running', 'running', `Running (${rows.length})`, true);
  section.append(...rows);
  return section;
}

/** Every card on the board but the archived: an archived chat is finished. */
function liveCards(/** @type {any} */ board) {
  return [...board.unsorted, ...board.phases.flatMap((/** @type {any} */ p) => Object.values(p.columns).flat())].filter(c => !c.archived);
}

const RUN_ALERTS = { late: 'past its expected finish', stopped: 'stopped when the chat was released' };

/** One run or timer: its chat (click to open), what runs, and when it should end; an alert offers the wake prompt. */
function runRow(/** @type {any} */ c, /** @type {string} */ label, /** @type {string} */ text, /** @type {string} */ alert, /** @type {string} */ taskId) {
  const row = el('div', `running-row${alert ? ' alert' : ''}`);
  const pill = button(c.title, () => vscode.postMessage({ type: 'open', id: c.id }));
  pill.className = 'status-pill';
  pill.title = 'Open chat';
  row.append(pill, el('span', 'running-label', label), el('span', 'muted', text));
  if (alert) {
    const wake = button('Copy wake prompt', () => vscode.postMessage({ type: 'copyWake', id: c.id, taskId }));
    wake.title = 'Copies a prompt that tells the chat what happened to its run or timer. Open the chat and paste it there.';
    row.append(button('Open chat', () => vscode.postMessage({ type: 'open', id: c.id })), wake);
  }
  return row;
}

function time(/** @type {number} */ at) {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Where every recently active chat stands, most urgent first; chats the owner removed stay off until they do something new. */
function statusStrip(/** @type {any} */ board) {
  const now = Date.now();
  const recent = liveCards(board).filter(c => now - (c.lastAt ?? 0) < RECENT_MS);
  const cards = recent.filter(c => !hiddenFromStrip(c, state.view.hidden, now));
  const strip = el('div', 'status');
  if (!cards.length) {
    strip.append(el('span', 'muted', recent.length
      ? 'Every recent chat was removed from this list; each comes back when it does something new.'
      : 'No chats active in the last 24 hours.'));
    return strip;
  }
  for (const s of STATUSES) {
    const group = cards.filter(c => statusOf(c, now, state.limits, state.noReplyMs) === s.key);
    if (!group.length) {
      continue;
    }
    const key = `status:${s.key}`;
    const row = el('div', `status-group ${s.key}${folded(key) ? ' folded' : ''}`);
    const label = el('span', 'status-label', `${s.label} (${group.length})`);
    label.title = s.hint;
    row.append(foldToggle(key), label);
    for (const c of group) {
      row.append(statusItem(c, s.hint));
    }
    strip.append(row);
  }
  return strip;
}

/** A chat in the status strip: click to open it; the × on hover removes it from the strip until it does something new. */
function statusItem(/** @type {any} */ c, /** @type {string} */ hint) {
  const item = el('span', 'status-item');
  const pill = button(c.title, () => vscode.postMessage({ type: 'open', id: c.id }));
  pill.className = 'status-pill';
  pill.title = `${hint}\nClick to open the chat.`;
  const remove = button('×', () => vscode.postMessage({ type: 'hide', id: c.id, lastAt: c.lastAt ?? 0 }));
  remove.className = 'status-remove';
  remove.title = 'Remove from this list. The chat comes back when it does something new; its card stays on the board.';
  item.append(pill, remove);
  return item;
}

/** The arrow that folds a status group to one row, or a phase to its head and role headings; kept across restarts. */
function foldToggle(/** @type {string} */ key) {
  const isFolded = folded(key);
  const toggle = button(isFolded ? '▸' : '▾', () => vscode.postMessage({ type: 'fold', key, folded: !isFolded }));
  toggle.className = 'fold';
  toggle.title = isFolded ? 'Unfold' : 'Fold';
  return toggle;
}

function folded(/** @type {string} */ key) {
  return state.view.folded.includes(key);
}

function phaseSection(/** @type {any} */ phase) {
  const key = `phase:${phase.name}`;
  const isFolded = folded(key);
  const section = el('section', 'phase');
  const head = el('div', 'phase-head');
  head.append(foldToggle(key), el('h2', '', `Phase ${phase.name}`));
  for (const step of phase.steps) {
    head.append(el('span', 'chip', step));
  }
  const count = COLUMNS.reduce((n, role) => n + phase.columns[role].length, 0);
  head.append(el('span', 'muted right', `${count} chat${count === 1 ? '' : 's'} · ≈ ${money(phase.costUsd)}`));
  section.append(head);
  if (phase.relay && !isFolded) {
    section.append(relaySection(phase));
  }
  const columns = el('div', 'columns');
  for (const role of COLUMNS) {
    const col = el('div', 'column');
    const chats = phase.columns[role];
    const heading = el('h3', '', role);
    const total = chats.reduce((/** @type {any} */ t, /** @type {any} */ c) =>
      ({ added: t.added + c.changes.added, removed: t.removed + c.changes.removed }), { added: 0, removed: 0 });
    if (total.added || total.removed) {
      heading.append(' ', changeSpans(total));
    }
    col.append(heading);
    if (isFolded) {
      columns.append(col);
      continue;
    }
    if (!chats.length) {
      col.append(el('p', 'muted empty', 'none'));
    }
    chats.forEach((/** @type {any} */ c, /** @type {number} */ i) => col.append(card(c, chats.length > 1 ? `#${i + 1}` : '', phase.relay?.links[c.id])));
    columns.append(col);
  }
  section.append(columns);
  return section;
}

function card(/** @type {any} */ c, /** @type {string} */ number, /** @type {string[] | undefined} */ links) {
  const limit = limitOf(c, state.limits);
  const level = c.contextNow >= limit ? 'limit' : c.contextNow >= state.warnTokens ? 'warn' : 'ok';
  const box = el('div', `card ${level}${c.archived ? ' archived' : ''}`);
  if (c.archived && !state.view.expanded.includes(c.id)) {
    return archivedCard(box, c, number);
  }
  box.append(...cardHead(c, number));

  const meta = el('div', 'meta');
  if (c.step) {
    meta.append(el('span', 'chip', /^\d+$/.test(c.step) ? `audit ${c.step}` : c.step));
  }
  if (c.role === 'other' || !c.phase) {
    meta.append(el('span', 'muted', c.role));
  }
  if (c.phaseGuessed) {
    meta.append(el('span', 'muted', 'phase by time'));
  }
  if (c.overridden) {
    meta.append(el('span', 'muted', 'set by you'));
  }
  meta.append(el('span', 'muted', idle(c.lastAt)));
  if (c.calls && c.lastCallAt) {
    const cache = el('span', 'chip');
    cache.dataset.callAt = String(c.lastCallAt);
    updateCacheChip(cache);
    meta.append(cache);
  }
  if (c.waitingForOwner) {
    const waiting = el('span', 'chip alert', 'waits for you');
    waiting.title = 'This chat asked you a question. Open it and answer there.';
    meta.append(waiting);
  }
  if (c.editedProject) {
    const alert = el('span', 'chip alert', 'edited the project');
    alert.title = `A ${c.role} should change nothing in the project outside handoff/${c.phase}/.`;
    meta.append(alert);
  }
  box.append(meta);

  const bar = el('div', 'bar');
  const fill = el('div', 'fill');
  fill.style.width = `${Math.min(100, (100 * c.contextNow) / limit)}%`;
  bar.append(fill);
  bar.title = `${c.contextNow.toLocaleString()} tokens now, of ${limit.toLocaleString()}`;
  box.append(bar);

  const nums = el('div', 'nums muted',
    `${tokens(c.contextNow)} now · peak ${tokens(c.contextPeak)} · ${c.calls} calls · ≈ ${money(c.costUsd)}`);
  nums.title = `Read from cache ${tokens(c.totals.cacheRead)}, written to cache ${tokens(c.totals.cacheWrite)}, `
    + `fresh input ${tokens(c.totals.input)}, output ${tokens(c.totals.output)}${c.model ? `, ${c.model}` : ''}`;
  box.append(nums);

  if (c.codex && c.inRelay) {
    const limits = el('div', 'nums muted', CODEX_LIMITS);
    limits.title = "The relay's other rules hold in Codex chats too.";
    box.append(limits);
  }

  if (links?.length) {
    const linked = el('div', 'nums muted', `↔ ${links.join(', ')}`);
    linked.title = 'The chats this one exchanged relay messages with.';
    box.append(linked);
  }

  if (c.changes.files) {
    const changes = el('div', 'nums');
    changes.append(changesHover(c.changes));
    box.append(changes);
  }

  const actions = el('div', 'actions');
  actions.append(
    button('Copy last reply', () => vscode.postMessage({ type: 'copy', id: c.id })),
    openButton(c),
    button('Edit', () => vscode.postMessage({ type: 'edit', id: c.id })),
  );
  if (level === 'limit') {
    const handover = button('Copy hand-over prompt', () => vscode.postMessage({ type: 'copyHandover', id: c.id }));
    handover.title = c.inRelay
      ? 'Tells the chat to write its handover, create its successor and pass on the link. Paste it into the chat.'
      : 'Asks the chat for a prompt that starts a fresh chat where it left off. Paste it into the chat.';
    actions.append(handover);
  }
  box.append(actions);
  return box;
}

/** An archived chat's card, shrunk to its name and, quietly beneath, lines changed, Open chat and cost; its arrow expands it. */
function archivedCard(/** @type {HTMLElement} */ box, /** @type {any} */ c, /** @type {string} */ number) {
  const row = el('div', 'actions archived-row');
  if (c.changes.files) {
    const changes = el('span', 'nums');
    changes.append(changesHover(c.changes));
    row.append(changes);
  }
  row.append(openButton(c), el('span', 'nums muted cost', `≈ ${money(c.costUsd)}`));
  box.append(cardHead(c, number)[0], row);
  return box;
}

/** Opens the chat in VS Code, or shows its last reply when it has no VS Code chat. */
function openButton(/** @type {any} */ c) {
  return button(c.vscodeLink ? 'Open chat' : 'Show reply', () => vscode.postMessage({ type: 'open', id: c.id }));
}

/** The arrow on an archived chat's card: expands it to the full card, or shrinks it again; kept across restarts. */
function expandToggle(/** @type {any} */ c) {
  const expanded = state.view.expanded.includes(c.id);
  const toggle = button(expanded ? '▾' : '▸', () => vscode.postMessage({ type: 'expand', id: c.id, expanded: !expanded }));
  toggle.className = 'fold';
  toggle.title = expanded ? 'Shrink: this chat is archived' : 'Expand to the full card';
  return toggle;
}

/** An unsorted chat's card, with a pin on hover: pinned cards lead the list, oldest pin first. */
function unsortedCard(/** @type {any} */ c, /** @type {boolean} */ pinned) {
  const box = card(c, '');
  box.classList.add('pinnable');
  box.classList.toggle('pinned', pinned);
  const pin = button('📌', () => vscode.postMessage({ type: 'pin', id: c.id, pinned: !pinned }));
  pin.className = 'pin';
  pin.title = pinned ? 'Unpin' : 'Pin to the top of the unsorted chats';
  box.append(pin);
  return box;
}

/** The card's title and, beneath it, its task in less than a sentence; none when the chat gave no task. */
function cardHead(/** @type {any} */ c, /** @type {string} */ number) {
  const title = el('div', 'title', number ? `${number} ${c.title}` : c.title);
  if (c.archived) {
    title.prepend(expandToggle(c));
  }
  title.title = c.vscodeTitle ? `${c.title}\nIn VS Code's chat list: ${c.vscodeTitle}` : c.title;
  if (!c.task) {
    return [title];
  }
  const task = el('div', 'task muted', c.task.line);
  task.title = c.task.full;
  return [title, task];
}

/** Counts down the 5-minute prompt cache from the chat's last model call, then shows it cold. */
function updateCacheChip(/** @type {HTMLElement} */ chip) {
  const since = Date.now() - Number(chip.dataset.callAt);
  const left = CACHE_TTL_MS - since;
  if (left > 0) {
    const s = Math.ceil(left / 1000);
    chip.className = 'chip warm';
    chip.textContent = `cache ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    chip.title = 'The prompt cache stays warm for 5 minutes after the last model call. A message sent now re-reads the chat at the cheap cached price.';
  } else {
    chip.className = 'chip cold';
    chip.textContent = 'cache cold';
    chip.title = 'Over 5 minutes since the last model call: the next message re-writes the whole chat to the cache.';
    chip.hidden = since > 24 * 3600 * 1000;
  }
}

function dot(/** @type {string} */ level) {
  return el('span', `dot ${level}`);
}

function idle(/** @type {number | undefined} */ at) {
  if (!at) {
    return '';
  }
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) {
    return 'active now';
  }
  if (min < 60) {
    return `idle ${min}m`;
  }
  if (min < 24 * 60) {
    return `idle ${Math.floor(min / 60)}h ${min % 60}m`;
  }
  return new Date(at).toLocaleDateString();
}
