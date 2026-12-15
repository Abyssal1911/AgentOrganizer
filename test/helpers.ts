import { ChatCard } from '../src/board';
import { zeroUsage } from '../src/pricing';
import { ChatStats, noChanges } from '../src/transcripts';

/** A chat's transcript stats: one call, no turns, $1; the fields given replace these. */
export function chat(id: string, firstPrompt: string, extra: Partial<ChatStats> = {}): ChatStats {
  return {
    id, file: '', firstPrompt, firstAt: 0, lastAt: 0, calls: 1, contextNow: 0, contextPeak: 0,
    totals: zeroUsage(), costUsd: 1, lastReply: '', changes: noChanges(), relay: [], waitingForOwner: false, wokenWhileWaiting: 0,
    turnOpen: false, askingOwner: false, checkIn: '', stepStarts: [], busy: [], runs: [], ...extra,
  };
}

/** A board card for a developer in a relay that ended its turn; the fields given replace these. */
export function card(id: string, extra: Partial<ChatCard> = {}): ChatCard {
  return {
    id, title: id, role: 'developer', stepStarts: [], busy: [], phaseGuessed: false, overridden: false, archived: false, inRelay: true,
    waitingForOwner: false, wokenWhileWaiting: 0, turnOpen: false, calls: 1, contextNow: 1000, contextPeak: 1000,
    totals: zeroUsage(), costUsd: 0, changes: noChanges(), runs: [], ...extra,
  };
}
