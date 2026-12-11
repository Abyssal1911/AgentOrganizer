import { ChatCard } from '../board';
import { noReplyText } from '../events';
import { Alert, RelayEntry } from './view';

/**
 * Marks each chat that got a relay message and ended its turn without
 * answering: no relay message of its own since, not mid-turn, not asking the
 * owner. A message needs no reply when its sender waited for the owner as it
 * sent it (a holding line), or has messaged another chat since (it moved on,
 * as a director does after approving a step's last report).
 */
export function awaitingReplies(cards: ChatCard[], entries: RelayEntry[]): void {
  for (const card of cards) {
    const incoming = entries.filter(e => e.to.id === card.id && !e.message.cancelled && !e.message.whileWaiting).at(-1);
    const answered = incoming && entries.some(e => e.message.at > incoming.message.at
      && (e.from.id === card.id || (e.from.id === incoming.from.id && e.to.id !== card.id)));
    card.awaitingReply = incoming && !answered && !card.turnOpen && !card.waitingForOwner
      ? { since: Math.max(incoming.message.at, card.lastAt ?? 0), from: incoming.from.title }
      : undefined;
  }
}

/** The phase's alerts for replies overdue now. */
export function noReplyAlerts(cards: ChatCard[], now: number, noReplyMs: number): Alert[] {
  return cards.flatMap(c => {
    const text = noReplyText(c, now, noReplyMs);
    return text ? [{ level: 'warn' as const, text }] : [];
  });
}
