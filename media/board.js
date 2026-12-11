// @ts-check
const CACHE_TTL_MS = 5 * 60 * 1000;

/** @type {any} */
let state;
let unsortedOpen = false;
let earlierOpen = false;
let runsKey = '';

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
  actions.append(button('Open run window', () => vscode.postMessage({ type: 'openRun', phase: r.phase })));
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
    changes.append(changesHover(c.changes));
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
