// @ts-check
// The run window: one phase run as a feed of agent turns, with the owner's
// approval gate and a message box at the bottom.

/** @type {any} */
let data;
let feedKey = '';
let dockKey = '';
/** Turns whose steps, message or full reply the owner opened. */
const opened = new Set();

window.addEventListener('message', e => {
  if (e.data.type === 'run') {
    data = e.data;
    renderHead();
    renderFeed();
    renderDock();
  } else if (e.data.type === 'files') {
    const text = /** @type {HTMLTextAreaElement} */ (document.getElementById('compose-text'));
    text.value = `${text.value.trimEnd()}${text.value.trim() ? '\n\n' : ''}Files: ${e.data.files.join(', ')}`;
    text.focus();
  }
});
// The working agent's clock ticks without a redraw.
setInterval(() => document.querySelectorAll('[data-live-since]').forEach(n => {
  n.textContent = `working ${duration(Date.now() - Number(/** @type {HTMLElement} */ (n).dataset.liveSince))}`;
}), 1000);
vscode.postMessage({ type: 'ready' });

// ---- Header ---------------------------------------------------------------

function renderHead() {
  const head = /** @type {HTMLElement} */ (document.getElementById('head'));
  if (!document.getElementById('status-line')) {
    const status = el('div');
    status.id = 'status-line';
    head.append(status, controls());
  }
  const r = data.run;
  const line = el('div', 'phase-head');
  line.append(el('h2', '', `Run ${r.phase}`), el('span', `chip status-${r.status}`, r.status));
  if (!r.alive && (r.status === 'working' || r.status === 'waiting')) {
    line.append(el('span', 'chip status-error', 'conductor not running'));
  }
  line.append(el('span', 'muted', `≈ ${money(r.costUsd)} of ${money(data.budgetUsd)} · ${r.deliveries} messages`));
  const actions = el('span', 'right');
  if (r.alive) {
    actions.append(button('Stop', () => vscode.postMessage({ type: 'stop' })));
  } else if (r.status !== 'done') {
    actions.append(button('Resume', () => vscode.postMessage({ type: 'resume' })));
  }
  line.append(actions);
  const status = /** @type {HTMLElement} */ (document.getElementById('status-line'));
  status.replaceChildren(line, el('div', 'activity', r.activity), roleTotals());
  syncControls();
}

/** Time worked and lines changed per agent across the run. */
function roleTotals() {
  const row = el('div', 'role-totals');
  for (const role of COLUMNS) {
    const turns = data.turns.filter((/** @type {any} */ t) => t.role === role);
    const box = el('span', 'role-total');
    box.append(el('span', `role-badge ${role}`, cap(role)));
    if (!turns.length) {
      box.append(el('span', 'muted', ' not started'));
    } else {
      const worked = turns.reduce((/** @type {number} */ n, /** @type {any} */ t) => n + (t.live ? Date.now() - t.startedAt : t.endedAt - t.startedAt), 0);
      box.append(el('span', 'muted', ` ${turns.length} turn${turns.length > 1 ? 's' : ''} · ${duration(worked)} `));
      const changes = sumChanges(turns);
      if (changes.files) {
        box.append(changesHover(changes));
      }
    }
    row.append(box);
  }
  return row;
}

/** Built once; later updates only set their values. */
function controls() {
  const box = el('div', 'controls');
  const mode = el('span', 'mode');
  for (const [value, label] of [['every', 'Approve every message'], ['auto', 'Only when needed']]) {
    const option = el('label');
    const radio = /** @type {HTMLInputElement} */ (el('input'));
    radio.type = 'radio';
    radio.name = 'mode';
    radio.value = value;
    radio.id = `mode-${value}`;
    radio.addEventListener('change', sendControl);
    option.append(radio, ` ${label}`);
    mode.append(option);
  }
  const pause = el('label');
  const check = /** @type {HTMLInputElement} */ (el('input'));
  check.type = 'checkbox';
  check.id = 'pause-new-step';
  check.addEventListener('change', sendControl);
  pause.append(check, ' pause at each new step');
  pause.title = 'In "only when needed" mode, still wait for you when the director starts a new step.';
  mode.append(pause);
  const models = el('span', 'models');
  for (const role of COLUMNS) {
    const label = el('label', '', `${cap(role)} `);
    const select = /** @type {HTMLSelectElement} */ (el('select'));
    select.id = `model-${role}`;
    select.addEventListener('change', sendControl);
    label.append(select);
    models.append(label);
  }
  box.append(mode, models);
  return box;
}

function syncControls() {
  const c = data.control;
  /** @type {HTMLInputElement} */ (document.getElementById(c.autoApprove ? 'mode-auto' : 'mode-every')).checked = true;
  const pause = /** @type {HTMLInputElement} */ (document.getElementById('pause-new-step'));
  pause.checked = c.pauseAtNewStep;
  pause.disabled = !c.autoApprove;
  for (const role of COLUMNS) {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById(`model-${role}`));
    if (document.activeElement === select) {
      continue;
    }
    const value = c.models[role] || data.defaultModel;
    if (select.options.length !== data.models.length) {
      select.replaceChildren(...data.models.map((/** @type {string} */ m) => {
        const option = /** @type {HTMLOptionElement} */ (el('option', '', modelName(m)));
        option.value = m;
        return option;
      }));
    }
    select.value = value;
  }
}

function sendControl() {
  const auto = /** @type {HTMLInputElement} */ (document.getElementById('mode-auto')).checked;
  /** @type {Record<string, string>} */
  const models = {};
  for (const role of COLUMNS) {
    const value = /** @type {HTMLSelectElement} */ (document.getElementById(`model-${role}`)).value;
    if (value !== data.defaultModel) {
      models[role] = value;
    }
  }
  const pause = /** @type {HTMLInputElement} */ (document.getElementById('pause-new-step'));
  pause.disabled = !auto;
  vscode.postMessage({ type: 'control', control: { autoApprove: auto, pauseAtNewStep: pause.checked, models } });
}

// ---- Feed -----------------------------------------------------------------

function renderFeed() {
  const key = JSON.stringify(data.turns);
  if (key === feedKey) {
    return;
  }
  feedKey = key;
  const feed = /** @type {HTMLElement} */ (document.getElementById('feed'));
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  if (!data.turns.length) {
    feed.replaceChildren(el('p', 'muted', data.run.status === 'working' ? 'The director is reading the brief...' : 'No turns yet.'));
  } else {
    feed.replaceChildren(...data.turns.map(turnCard));
  }
  if (atBottom) {
    feed.scrollTop = feed.scrollHeight;
  }
}

function turnCard(/** @type {any} */ t) {
  const box = el('div', `turn ${t.role}${t.live ? ' live' : ''}`);
  const head = el('div', 'turn-head');
  head.append(el('span', `role-badge ${t.role}`, cap(t.role)), el('span', 'muted', `from the ${t.from}`));
  if (t.model) {
    head.append(el('span', 'chip', modelName(t.model)));
  }
  head.append(el('span', 'muted', new Date(t.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
  if (t.live) {
    const clock = el('span', 'live-clock', `working ${duration(Date.now() - t.startedAt)}`);
    clock.dataset.liveSince = String(t.startedAt);
    head.append(clock);
  } else {
    head.append(el('span', 'muted', duration(t.endedAt - t.startedAt)));
  }
  head.append(el('span', 'muted', `${t.tools} tool call${t.tools === 1 ? '' : 's'}`));
  if (t.changes.files) {
    head.append(changesHover(t.changes));
  }
  box.append(head);

  box.append(foldable(t, 'message', t.message, 3, 'message'));
  if (t.live) {
    const recent = t.items.slice(-6);
    const steps = el('div', 'steps live-steps');
    recent.forEach((/** @type {any} */ i) => steps.append(stepRow(t, i)));
    box.append(steps);
  } else if (t.reply) {
    box.append(foldable(t, 'reply', t.reply, 12, 'report'));
  }
  if (t.items.length && !t.live) {
    const details = /** @type {HTMLDetailsElement} */ (el('details', 'steps'));
    details.open = opened.has(`${t.key}:steps`);
    details.addEventListener('toggle', () => toggle(`${t.key}:steps`, details.open));
    details.append(el('summary', 'muted', `Steps (${t.items.length})`));
    t.items.forEach((/** @type {any} */ i) => details.append(stepRow(t, i)));
    box.append(details);
  }
  return box;
}

/** A long text shown in brief, with a link to show all of it. */
function foldable(/** @type {any} */ t, /** @type {string} */ part, /** @type {string} */ text, /** @type {number} */ lines, /** @type {string} */ label) {
  const key = `${t.key}:${part}`;
  const all = text.split('\n');
  const box = el('div', `turn-${part}`);
  const open = opened.has(key) || all.length <= lines;
  box.append(el('div', 'text', open ? text : all.slice(0, lines).join('\n')));
  if (all.length > lines) {
    const more = el('a', 'more', open ? `Show less` : `Show the whole ${label} (${all.length} lines)`);
    more.addEventListener('click', () => {
      toggle(key, !open);
      feedKey = '';
      renderFeed();
    });
    box.append(more);
  }
  return box;
}

function stepRow(/** @type {any} */ t, /** @type {any} */ i) {
  if (i.kind === 'text') {
    const text = i.text.length > 400 ? i.text.slice(0, 397) + '...' : i.text;
    return el('div', 'step step-text', text);
  }
  if (i.kind === 'tool') {
    const row = el('div', 'step step-tool');
    row.append(el('span', 'tool-name', i.name), el('span', 'muted', ` ${i.detail}`));
    return row;
  }
  const row = el('a', 'step step-edit');
  row.append(el('span', 'tool-name', i.created ? 'Created' : 'Edited'), ` ${i.file} `, changeSpans(i));
  row.title = 'Open this change in a diff';
  row.addEventListener('click', () => vscode.postMessage({ type: 'diff', session: t.session, toolUseId: i.toolUseId, file: i.file }));
  return row;
}

function toggle(/** @type {string} */ key, /** @type {boolean} */ on) {
  if (on) {
    opened.add(key);
  } else {
    opened.delete(key);
  }
}

// ---- Dock: the gate and the message box ------------------------------------

function renderDock() {
  const r = data.run;
  const key = JSON.stringify([r.pending, r.status, r.alive]);
  if (!document.getElementById('compose-text')) {
    buildComposer();
  }
  updateComposer();
  if (key === dockKey) {
    return;
  }
  dockKey = key;
  const box = /** @type {HTMLElement} */ (document.getElementById('gate-box'));
  box.replaceChildren(...(r.pending && r.status !== 'done' ? [gate(r, r.pending, { resumes: true })] : []));
}

function buildComposer() {
  const box = /** @type {HTMLElement} */ (document.getElementById('composer'));
  const to = /** @type {HTMLSelectElement} */ (el('select'));
  to.id = 'compose-to';
  for (const role of COLUMNS) {
    const option = /** @type {HTMLOptionElement} */ (el('option', '', `to the ${role}`));
    option.value = role;
    to.append(option);
  }
  to.addEventListener('change', () => { to.dataset.chosen = '1'; });
  const text = /** @type {HTMLTextAreaElement} */ (el('textarea'));
  text.id = 'compose-text';
  text.rows = 3;
  text.placeholder = 'Message an agent (Ctrl+Enter sends)';
  const send = /** @type {HTMLButtonElement} */ (button('Send', () => {
    if (!text.value.trim()) {
      return;
    }
    vscode.postMessage({ type: 'compose', to: to.value, text: text.value });
    text.value = '';
  }));
  send.id = 'compose-send';
  text.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      send.click();
    }
  });
  const hint = el('span', 'muted');
  hint.id = 'compose-hint';
  const row = el('div', 'actions');
  row.append(to, button('Add files', () => vscode.postMessage({ type: 'addFiles' })), send, hint);
  box.append(text, row);
}

/** The send button says what sending does in the run's current state. */
function updateComposer() {
  const r = data.run;
  const to = /** @type {HTMLSelectElement} */ (document.getElementById('compose-to'));
  const send = /** @type {HTMLButtonElement} */ (document.getElementById('compose-send'));
  const hint = /** @type {HTMLElement} */ (document.getElementById('compose-hint'));
  if (!to.dataset.chosen && r.pending && r.pending.to !== 'owner') {
    to.value = r.pending.to;
  }
  const working = r.alive && r.status === 'working';
  send.disabled = r.status === 'done' || (!working && !r.pending);
  send.textContent = working ? 'Stop and send' : 'Send';
  hint.textContent = r.status === 'done' ? 'The run is finished.'
    : working ? `Stops the agent that is working and sends this instead.`
      : r.pending ? `Sent instead of the waiting message${r.alive ? '' : '; resumes the run'}.`
        : 'Resume the run to send messages.';
}

// ---- Small helpers ----------------------------------------------------------

function sumChanges(/** @type {any[]} */ turns) {
  /** @type {Map<string, {file: string, added: number, removed: number}>} */
  const byFile = new Map();
  for (const t of turns) {
    for (const f of t.changes.byFile) {
      const total = byFile.get(f.file) ?? { file: f.file, added: 0, removed: 0 };
      total.added += f.added;
      total.removed += f.removed;
      byFile.set(f.file, total);
    }
  }
  const files = [...byFile.values()].sort((a, b) => b.added + b.removed - a.added - a.removed);
  return {
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    files: files.length,
    byFile: files,
  };
}

function modelName(/** @type {string} */ id) {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(id);
  return m ? `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
}

function duration(/** @type {number} */ ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) {
    return `${s}s`;
  }
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
