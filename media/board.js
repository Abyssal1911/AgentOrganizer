// @ts-check
const vscode = acquireVsCodeApi();
const COLUMNS = ['director', 'developer', 'auditor'];
const CACHE_TTL_MS = 5 * 60 * 1000;

/** @type {any} */
let state;
let unsortedOpen = false;
let earlierOpen = false;
let runsKey = '';
/** What the owner has typed, kept across redraws. @type {Map<string, string>} */
const drafts = new Map();

window.addEventListener('message', e => {
  if (e.data.type === 'board') {
    state = e.data;
    // Runs are redrawn only when they change, so typing in a gate is never interrupted.
    const key = JSON.stringify([state.runs, state.hasKey, state.projectPath, state.budgetUsd]);
    if (key !== runsKey) {
      runsKey = key;
      renderRuns();
    }
    render();
  }
});
// Idle times move on even when no transcript changes.
setInterval(() => state && render(), 30000);
// Cache countdowns tick in place, without redrawing the board.
setInterval(() => document.querySelectorAll('[data-call-at]').forEach(n => updateCacheChip(/** @type {HTMLElement} */ (n))), 1000);
vscode.postMessage({ type: 'ready' });

function render() {
  const app = document.getElementById('app');
  if (!app) {
    return;
  }
  const { board, projects, selected } = state;
  const root = el('div');
  root.append(header(projects, selected, board));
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
    board.unsorted.forEach((/** @type {any} */ c) => list.append(card(c, '')));
    details.append(list);
    root.append(details);
  }
  app.replaceChildren(root);
}

// ---- Phase runs -----------------------------------------------------------

function renderRuns() {
  ensureNewPhaseForm();
  const list = document.getElementById('run-list');
  if (!list) {
    return;
  }
  const root = el('div');
  if (!state.hasKey) {
    const notice = el('div', 'notice');
    notice.append(el('span', '', 'Phase runs need your Anthropic API key. '), button('Set API key', () => vscode.postMessage({ type: 'setKey' })));
    root.append(notice);
  }
  const isActive = (/** @type {any} */ r) => r.alive || r.status === 'waiting' || r.status === 'working' || (r.pending && r.status !== 'done');
  const active = state.runs.filter(isActive);
  const earlier = state.runs.filter((/** @type {any} */ r) => !isActive(r));
  active.forEach((/** @type {any} */ r) => root.append(runCard(r)));
  if (earlier.length) {
    const details = el('details', 'unsorted');
    details.open = earlierOpen;
    details.addEventListener('toggle', () => { earlierOpen = details.open; });
    details.append(el('summary', '', `Earlier runs (${earlier.length})`));
    earlier.forEach((/** @type {any} */ r) => details.append(runCard(r)));
    root.append(details);
  }
  list.replaceChildren(root);
}

/** Built once: the form keeps its text while runs redraw around it. */
function ensureNewPhaseForm() {
  const box = document.getElementById('runs');
  if (!box || document.getElementById('new-phase')) {
    return;
  }
  const details = /** @type {HTMLDetailsElement} */ (el('details', 'new-phase'));
  details.id = 'new-phase';
  details.open = !state.runs.length;
  details.append(el('summary', '', 'Start a phase run'));
  const name = /** @type {HTMLInputElement} */ (el('input'));
  name.placeholder = 'Phase, e.g. Z2';
  const brief = /** @type {HTMLTextAreaElement} */ (el('textarea'));
  brief.rows = 5;
  brief.placeholder = 'Brief for the director: what this phase must achieve, what to read first, anything to avoid.';
  const start = button('Start phase', () => {
    vscode.postMessage({ type: 'startPhase', phase: name.value, brief: brief.value });
    name.value = '';
    brief.value = '';
    details.open = false;
  });
  details.append(name, brief, el('div', 'muted', 'The director writes the first step prompt; you approve every message before it is sent.'), start);
  const list = el('div');
  list.id = 'run-list';
  box.replaceChildren(el('h2', 'section-title', 'Phase runs'), details, list);
}

function runCard(/** @type {any} */ r) {
  const box = el('div', `run ${r.status}`);
  const head = el('div', 'phase-head');
  head.append(el('h2', '', `Run ${r.phase}`), el('span', `chip status-${r.status}`, r.status));
  if (!r.alive && (r.status === 'working' || r.status === 'waiting')) {
    head.append(el('span', 'chip status-error', 'conductor not running'));
  }
  head.append(el('span', 'muted right', `≈ ${money(r.costUsd)} of ${money(state.budgetUsd)} · ${r.deliveries} messages`));
  box.append(head, el('div', 'activity', r.activity));

  const actions = el('div', 'actions');
  if (r.alive) {
    actions.append(button('Stop', () => vscode.postMessage({ type: 'stopRun', phase: r.phase })));
  } else if (r.status !== 'done') {
    actions.append(button('Resume', () => vscode.postMessage({ type: 'resumeRun', phase: r.phase })));
  }
  box.append(actions);
  if (r.pending && r.status !== 'done') {
    box.append(gate(r, r.pending));
  }
  return box;
}

/** The owner's approval point for one pending message. */
function gate(/** @type {any} */ r, /** @type {any} */ p) {
  const box = el('div', 'gate');
  const forOwner = p.to === 'owner';
  const title = forOwner
    ? (p.phaseDone ? 'The director reports the phase is done' : `From the ${p.from}, for you`)
    : `${cap(p.from)} → ${p.to}${p.newSession ? ' (fresh session)' : ''}: approve, edit, or send a note back`;
  box.append(el('div', 'gate-title', title));
  if (p.note) {
    box.append(el('div', 'note', p.note));
  }
  if (p.file) {
    box.append(button('Open full reply', () => vscode.postMessage({ type: 'openFile', file: p.file })));
  }
  const decide = (/** @type {any} */ decision) =>
    vscode.postMessage({ type: 'decide', phase: r.phase, decision: { pendingId: p.id, ...decision } });

  if (forOwner) {
    box.append(el('pre', 'message', p.text));
    const answer = draftArea(`${r.phase}:${p.id}:answer`, '', 4, 'Your answer');
    const to = /** @type {HTMLSelectElement} */ (el('select'));
    const defaultTo = p.from === 'developer' ? 'developer' : 'director';
    for (const role of COLUMNS) {
      const option = /** @type {HTMLOptionElement} */ (el('option', '', `to the ${role}`));
      option.value = role;
      option.selected = role === defaultTo;
      to.append(option);
    }
    const row = el('div', 'actions');
    row.append(to, button('Send', () => answer.value.trim() && decide({ action: 'send', to: to.value, text: answer.value })));
    if (p.phaseDone || p.from === 'auditor') {
      row.append(button('Finish phase', () => decide({ action: 'finish' })));
    }
    box.append(answer, row);
  } else {
    const message = draftArea(`${r.phase}:${p.id}:text`, p.text, 10, '');
    const row = el('div', 'actions');
    row.append(button(`Send to ${p.to}`, () => decide({ action: 'send', text: message.value })));
    box.append(message, row);
    if (p.from !== 'owner') {
      const back = draftArea(`${r.phase}:${p.id}:back`, '', 3, `Or a note back to the ${p.from} instead`);
      const backRow = el('div', 'actions');
      backRow.append(button(`Send note to ${p.from}`, () => back.value.trim() && decide({ action: 'send', to: p.from, text: back.value })));
      box.append(back, backRow);
    }
  }
  if (!(r.alive && r.status === 'waiting')) {
    box.classList.add('inactive');
    box.append(el('div', 'muted', r.alive ? 'The conductor is busy.' : 'Resume the run to act on this.'));
    box.querySelectorAll('textarea, select, button').forEach(n => {
      if (n.textContent !== 'Open full reply') {
        /** @type {HTMLButtonElement} */ (n).disabled = true;
      }
    });
  }
  return box;
}

function draftArea(/** @type {string} */ key, /** @type {string} */ initial, /** @type {number} */ rows, /** @type {string} */ placeholder) {
  const area = /** @type {HTMLTextAreaElement} */ (el('textarea'));
  area.rows = rows;
  area.placeholder = placeholder;
  area.value = drafts.get(key) ?? initial;
  area.addEventListener('input', () => drafts.set(key, area.value));
  return area;
}

function cap(/** @type {string} */ s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---- Chat board -----------------------------------------------------------

function header(/** @type {any[]} */ projects, /** @type {string} */ selected, /** @type {any} */ board) {
  const bar = el('div', 'header');
  const select = /** @type {HTMLSelectElement} */ (el('select'));
  for (const p of projects) {
    const option = /** @type {HTMLOptionElement} */ (el('option', '', p.label));
    option.value = p.dir;
    option.selected = p.dir === selected;
    select.append(option);
  }
  select.addEventListener('change', () => vscode.postMessage({ type: 'project', dir: select.value }));
  bar.append(select, el('span', 'muted', `≈ ${money(board.costUsd)} at list price`));
  const legend = el('div', 'legend muted');
  legend.append(
    dot('ok'), ` under ${tokens(state.warnTokens)}  `,
    dot('warn'), ` ${tokens(state.warnTokens)}+  `,
    dot('limit'), ` ${tokens(state.limitTokens)}+ start a fresh chat`,
  );
  bar.append(legend);
  return bar;
}

function phaseSection(/** @type {any} */ phase) {
  const section = el('section', 'phase');
  const head = el('div', 'phase-head');
  head.append(el('h2', '', `Phase ${phase.name}`));
  for (const step of phase.steps) {
    head.append(el('span', 'chip', step));
  }
  head.append(el('span', 'muted right', `≈ ${money(phase.costUsd)}`));
  section.append(head);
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
    if (!chats.length) {
      col.append(el('p', 'muted empty', 'none'));
    }
    chats.forEach((/** @type {any} */ c, /** @type {number} */ i) => col.append(card(c, chats.length > 1 ? `#${i + 1}` : '')));
    columns.append(col);
  }
  section.append(columns);
  return section;
}

function card(/** @type {any} */ c, /** @type {string} */ number) {
  const level = c.contextNow >= state.limitTokens ? 'limit' : c.contextNow >= state.warnTokens ? 'warn' : 'ok';
  const box = el('div', `card ${level}${c.archived ? ' archived' : ''}`);
  const title = el('div', 'title', number ? `${number} ${c.title}` : c.title);
  title.title = c.title;
  box.append(title);

  const meta = el('div', 'meta');
  if (c.step) {
    meta.append(el('span', 'chip', c.step));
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
  if (c.changes.files && (c.role === 'director' || c.role === 'auditor')) {
    const alert = el('span', 'chip alert', 'edited the project');
    alert.title = `A ${c.role} should change nothing in the project.`;
    meta.append(alert);
  }
  box.append(meta);

  const bar = el('div', 'bar');
  const fill = el('div', 'fill');
  fill.style.width = `${Math.min(100, (100 * c.contextNow) / state.limitTokens)}%`;
  bar.append(fill);
  bar.title = `${c.contextNow.toLocaleString()} tokens now, of ${state.limitTokens.toLocaleString()}`;
  box.append(bar);

  const nums = el('div', 'nums muted',
    `${tokens(c.contextNow)} now · peak ${tokens(c.contextPeak)} · ${c.calls} calls · ≈ ${money(c.costUsd)}`);
  nums.title = `Read from cache ${tokens(c.totals.cacheRead)}, written to cache ${tokens(c.totals.cacheWrite)}, `
    + `fresh input ${tokens(c.totals.input)}, output ${tokens(c.totals.output)}${c.model ? `, ${c.model}` : ''}`;
  box.append(nums);

  if (c.changes.files) {
    const changes = el('div', 'nums');
    changes.append(changeSpans(c.changes), el('span', 'muted', ` · ${c.changes.files} file${c.changes.files > 1 ? 's' : ''}`));
    changes.title = 'Lines changed by this chat\'s edit tools in files inside the project. Changes made through shell commands are not counted.';
    box.append(changes);
  }

  const actions = el('div', 'actions');
  actions.append(
    button('Copy last reply', () => vscode.postMessage({ type: 'copy', id: c.id })),
    button(c.vscodeChatId ? 'Open chat' : 'Show reply', () => vscode.postMessage({ type: 'open', id: c.id })),
    button('Edit', () => vscode.postMessage({ type: 'edit', id: c.id })),
  );
  box.append(actions);
  return box;
}

function changeSpans(/** @type {{added: number, removed: number}} */ c) {
  const span = el('span', 'changes');
  span.append(el('span', 'added', `+${c.added.toLocaleString()}`), ' ', el('span', 'removed', `−${c.removed.toLocaleString()}`));
  return span;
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

function el(/** @type {string} */ tag, cls = '', text = '') {
  const node = document.createElement(tag);
  if (cls) {
    node.className = cls;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

function button(/** @type {string} */ label, /** @type {() => void} */ onClick) {
  const b = el('button', '', label);
  b.addEventListener('click', onClick);
  return b;
}

function dot(/** @type {string} */ level) {
  return el('span', `dot ${level}`);
}

function tokens(/** @type {number} */ n) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
}

function money(/** @type {number} */ usd) {
  return `$${usd.toFixed(2)}`;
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
