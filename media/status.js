// @ts-check
// Where a chat stands, for the Board view's status strip. Also loaded by the tests under Node.

/** A turn with no new transcript line for this long may be stuck, or waiting for a tool approval. */
const STALL_MS = 10 * 60 * 1000;
/** Strip groups, most urgent first. */
const STATUSES = [
  { key: 'waiting', label: 'Waiting for you', hint: 'The chat asked you something. Open it and answer there.' },
  { key: 'noreply', label: 'No reply', hint: 'A chat sent this one a relay message, and it ended its turn without answering. Open it and check.' },
  { key: 'handover', label: 'Needs hand-over', hint: 'Past the hand-over limit of its role (lower for a director). Copy the hand-over prompt and paste it into the chat.' },
  { key: 'working', label: 'Working', hint: 'Mid-turn: thinking, or running a tool.' },
  { key: 'stalled', label: 'Stalled?', hint: 'Mid-turn, but nothing new for 10 minutes: a long command, or a tool waiting for your approval in the chat.' },
  { key: 'idle', label: 'Idle', hint: 'Turn finished; nothing pending.' },
];

/** A chat's hand-over limit by its role; a chat outside a role gets the developer's (limits.ts, limitFor). */
function limitOf(/** @type {any} */ c, /** @type {{director: number, developer: number, auditor: number}} */ limits) {
  return c.role === 'director' || c.role === 'auditor' ? limits[c.role] : limits.developer;
}

/** The strip group of a chat card. */
function statusOf(/** @type {any} */ c, /** @type {number} */ now, /** @type {{director: number, developer: number, auditor: number}} */ limits, /** @type {number} */ noReplyMs) {
  if (c.waitingForOwner) {
    return 'waiting';
  }
  if (c.awaitingReply && now - c.awaitingReply.since > noReplyMs) {
    return 'noreply';
  }
  if (c.contextNow >= limitOf(c, limits)) {
    return 'handover';
  }
  if (c.turnOpen) {
    return now - (c.lastAt ?? 0) > STALL_MS ? 'stalled' : 'working';
  }
  return 'idle';
}

/**
 * A chat the owner removed from the strip stays off it until it does something new, or turns "Stalled?" after
 * its removal. An entry is its last activity and when it was removed; one saved before 0.9.11 has no removal time.
 */
function hiddenFromStrip(/** @type {any} */ c, /** @type {Record<string, number | {lastAt: number, at: number}>} */ hidden, /** @type {number} */ now = Date.now()) {
  const entry = Object.hasOwn(hidden, c.id) ? hidden[c.id] : undefined;
  if (entry === undefined) {
    return false;
  }
  const { lastAt, at } = typeof entry === 'number' ? { lastAt: entry, at: Infinity } : entry;
  const lastAtNow = c.lastAt ?? 0;
  const stalledSince = c.turnOpen ? lastAtNow + STALL_MS : Infinity;
  return lastAtNow <= lastAt && !(stalledSince < now && stalledSince > at);
}

if (typeof module !== 'undefined') {
  module.exports = { STALL_MS, STATUSES, statusOf, hiddenFromStrip };
}
