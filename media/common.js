// @ts-check
// Shared by the Board view and the run window.
const vscode = acquireVsCodeApi();
const COLUMNS = ['director', 'developer', 'auditor'];
/** What the owner has typed, kept across redraws. @type {Map<string, string>} */
const drafts = new Map();

/**
 * The owner's approval point for one pending message. With resumes, acting
 * on it while the conductor is not running resumes the run (the run window);
 * otherwise it waits for a resume (the Board view).
 */
function gate(/** @type {any} */ r, /** @type {any} */ p, /** @type {{resumes?: boolean}} */ opts = {}) {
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
  const resumable = opts.resumes && !r.alive && r.status !== 'done';
  if (resumable) {
    box.append(el('div', 'muted', 'The conductor is not running; acting on this resumes the run.'));
  } else if (!(r.alive && r.status === 'waiting')) {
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

/** Lines added and removed, with the per-file list on hover. */
function changesHover(/** @type {any} */ changes) {
  const box = el('span', 'changes-hover');
  box.append(changeSpans(changes), el('span', 'muted', ` · ${changes.files} file${changes.files > 1 ? 's' : ''}`), fileList(changes.byFile));
  return box;
}

/** The per-file list shown while hovering a chat's +/- line. */
function fileList(/** @type {{file: string, added: number, removed: number}[]} */ files) {
  const list = el('div', 'file-list');
  for (const f of files) {
    const row = el('div', 'file-row');
    row.append(changeSpans(f), el('span', 'file-name', f.file));
    list.append(row);
  }
  list.append(el('div', 'muted file-note', 'Edits by this chat\'s edit tools in project files; shell-made changes are not counted.'));
  return list;
}

function changeSpans(/** @type {{added: number, removed: number}} */ c) {
  const span = el('span', 'changes');
  span.append(el('span', 'added', `+${c.added.toLocaleString()}`), ' ', el('span', 'removed', `−${c.removed.toLocaleString()}`));
  return span;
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

function tokens(/** @type {number} */ n) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
}

function money(/** @type {number} */ usd) {
  return `$${usd.toFixed(2)}`;
}
