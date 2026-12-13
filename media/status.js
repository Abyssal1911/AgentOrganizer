// @ts-check
// Where a chat stands, for the Board view's status strip. Also loaded by the tests under Node.

/** A turn with no new transcript line for this long may be stuck, or waiting for a tool approval. */
const STALL_MS = 10 * 60 * 1000;
/** Strip groups, most urgent first. */
const STATUSES = [
  { key: 'waiting', label: 'Waiting for you', hint: 'The chat asked you something. Open it and answer there.' },
  { key: 'noreply', label: 'No reply', hint: 'A chat sent this one a relay message, and it ended its turn without answering. Open it and check.' },
  { key: 'handover', label: 'Needs hand-over', hint: 'Past the size limit, and not exempted by the director (or says it can hand over). Copy the hand-over prompt and paste it into the chat.' },
  { key: 'working', label: 'Working', hint: 'Mid-turn: thinking, or running a tool.' },
  { key: 'stalled', label: 'Stalled?', hint: 'Mid-turn, but nothing new for 10 minutes: a long command, or a tool waiting for your approval in the chat.' },
  { key: 'idle', label: 'Idle', hint: 'Turn finished; nothing pending.' },
];

/** The strip group of a chat card. */
function statusOf(/** @type {any} */ c, /** @type {number} */ now, /** @type {number} */ limitTokens, /** @type {number} */ noReplyMs) {
  if (c.waitingForOwner) {
    return 'waiting';
  }
  if (c.awaitingReply && now - c.awaitingReply.since > noReplyMs) {
    return 'noreply';
  }
  if (c.contextNow >= limitTokens && (!c.exempt || c.exempt.statement === 'can hand over')) {
    return 'handover';
  }
  if (c.turnOpen) {
    return now - (c.lastAt ?? 0) > STALL_MS ? 'stalled' : 'working';
  }
  return 'idle';
}

/** A chat the owner removed from the strip stays off it until it does something new. */
function hiddenFromStrip(/** @type {any} */ c, /** @type {Record<string, number>} */ hidden) {
  return Object.hasOwn(hidden, c.id) && (c.lastAt ?? 0) <= hidden[c.id];
}

if (typeof module !== 'undefined') {
  module.exports = { STALL_MS, STATUSES, statusOf, hiddenFromStrip };
}
