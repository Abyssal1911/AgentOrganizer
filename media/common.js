// @ts-check
// The Board view's shared helpers: line counts and small DOM builders.
const vscode = acquireVsCodeApi();
const COLUMNS = ['director', 'developer', 'auditor'];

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
