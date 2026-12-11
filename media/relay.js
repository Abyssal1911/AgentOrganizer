// @ts-check
// The phase relay's part of the Board view: charter, alerts, steps and the message timeline.

/** Phases whose message timeline the owner opened, kept across redraws. */
const openTimelines = new Set();

function relaySection(/** @type {any} */ phase) {
  const relay = phase.relay;
  const box = el('div', 'relay');
  const head = el('div', 'relay-head');
  const charter = el('span', `chip charter-${relay.charter.status}`, charterLabel(relay.charter));
  charter.title = relay.charter.line ? `Status: ${relay.charter.line}` : 'The director writes the charter while planning with you.';
  head.append(charter);
  if (relay.charter.status !== 'missing') {
    head.append(button('Open charter', () => vscode.postMessage({ type: 'openFile', file: relay.charter.file })));
  }
  for (const s of relay.steps) {
    const step = el('span', 'chip', `${s.title}: ${s.sent} sent`);
    step.title = `Plans and reports this developer sent the director. The charter allows ${relay.charter.rounds} review rounds for each plan and report.`;
    head.append(step);
  }
  box.append(head);
  for (const a of relay.alerts) {
    box.append(el('div', `relay-alert ${a.level}`, a.text));
  }
  if (relay.lines.length) {
    box.append(timeline(phase.name, relay.lines));
  }
  return box;
}

function charterLabel(/** @type {any} */ c) {
  return c.status === 'approved' ? 'charter approved' : c.status === 'draft' ? 'charter draft' : 'no charter';
}

/** Who sent what to whom, oldest first; a line opens its mirrored copy. */
function timeline(/** @type {string} */ phase, /** @type {any[]} */ lines) {
  const details = /** @type {HTMLDetailsElement} */ (el('details', 'timeline'));
  details.open = openTimelines.has(phase);
  details.addEventListener('toggle', () => (details.open ? openTimelines.add(phase) : openTimelines.delete(phase)));
  details.append(el('summary', '', `Messages (${lines.length})`));
  for (const l of lines) {
    const row = el('div', `relay-line${l.cancelled ? ' cancelled' : ''}${l.file ? ' link' : ''}`);
    row.append(
      el('span', 'muted', new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
      el('span', 'ends', `${l.from.role} → ${l.to.role}${l.kind === 'create' ? ' (new chat)' : ''}`),
    );
    if (l.changes.files) {
      row.append(changeSpans(l.changes));
    }
    row.append(el('span', 'summary', l.summary));
    row.title = `${l.from.title} → ${l.to.title}${l.changes.files ? `\nChanged ${l.changes.files} file(s) since its previous message.` : ''}${l.cancelled ? '\nCancelled before it was read.' : ''}`;
    if (l.file) {
      row.addEventListener('click', () => vscode.postMessage({ type: 'openFile', file: l.file }));
    }
    details.append(row);
  }
  return details;
}
