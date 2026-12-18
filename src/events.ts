import { ChatCard, PhaseGroup } from './board';
import { HandoverLimits, limitFor } from './relay/limits';

/** Chats quiet for longer than this raise nothing: an abandoned question from last week is not news. */
const RECENT_MS = 24 * 3600 * 1000;
/** The setting agentOrganizer.noReplyMinutes, by default. */
export const NO_REPLY_MS = 10 * 60 * 1000;

/** Something about a chat the owner should hear of; the key stays the same while the fact holds. */
export interface Event {
  key: string;
  card: ChatCard;
  text: string;
  kind: 'wait' | 'stop' | 'noreply' | 'handover' | 'woken' | 'model';
}

/** What a chat raises now, with the project's name in front; director is the model its phase's director runs on, if known. */
export function eventsOf(project: string, c: ChatCard, limits: HandoverLimits, now: number, noReplyMs = NO_REPLY_MS, director?: string): Event[] {
  if (c.archived || now - (c.lastAt ?? 0) >= RECENT_MS) {
    return [];
  }
  const name = `${project}: ${c.title}`;
  const out: Event[] = [];
  if (c.waitingForOwner) {
    out.push({ key: `wait:${c.id}`, card: c, kind: 'wait', text: `${name} waits for your answer.` });
  }
  const unanswered = noReplyText(c, now, noReplyMs);
  if (unanswered) {
    out.push({ key: `noreply:${c.id}:${c.awaitingReply!.since}`, card: c, kind: 'noreply', text: `${project}: ${unanswered}` });
  }
  if (c.inRelay && c.contextNow >= limitFor(limits, c.role)) {
    out.push({ key: `handover:${c.id}`, card: c, kind: 'handover', text: `${name} is past the size limit (${Math.round(c.contextNow / 1000)}k) and should hand over.` });
  }
  if (c.inRelay && c.role !== 'director' && c.model && director && !sameModel(c.model, director)) {
    out.push({ key: `model:${c.id}:${c.model}:${director}`, card: c, kind: 'model',
      text: `${name} ran its last reply on ${c.model}, but its director runs ${director}. Set ${director} in the chat's window.` });
  }
  if (c.wokenWhileWaiting) {
    out.push({ key: `woken:${c.id}:${c.wokenWhileWaiting}`, card: c, kind: 'woken', text: `${name} got a chat message while waiting for you; check it did not act on it.` });
  }
  return out;
}

/** True for one model; older transcripts write Claude's with a dot: claude-opus-5.5. */
function sameModel(a: string, b: string): boolean {
  return a.replace(/\./g, '-') === b.replace(/\./g, '-');
}

/**
 * The model each phase's newest director runs on, which its developers and
 * auditors should run too. A new director with no reply yet has none, so its
 * predecessor's model raises no false alert after a hand-over.
 */
export function directorModels(phases: PhaseGroup[]): Map<string, string | undefined> {
  return new Map(phases.map(p => [p.name, p.columns.director.at(-1)?.model]));
}

/** "<chat> has not answered <chat> for N minutes.", once a reply is overdue. */
export function noReplyText(c: ChatCard, now: number, noReplyMs: number): string | undefined {
  const waited = c.awaitingReply ? now - c.awaitingReply.since : 0;
  return waited > noReplyMs ? `${c.title} has not answered ${c.awaitingReply!.from} for ${Math.round(waited / 60000)} minutes.` : undefined;
}

/** Remembers which events the owner was told of. */
export class EventTracker {
  private told = new Set<string>();

  /** The events not told yet. An event that ends and comes back is news again. */
  update(events: Event[]): Event[] {
    const fresh = events.filter(e => !this.told.has(e.key));
    this.told = new Set(events.map(e => e.key));
    return fresh;
  }
}

/** The status-bar text: chats waiting and chats to hand over; undefined when there are none. */
/** A phase's relay stopped for the owner (a time or cost cap): one event per stopped step, opening its director. */
export function stopEvents(project: string, phases: PhaseGroup[], now: number): Event[] {
  return phases.flatMap(p => {
    const card = p.columns.director.at(-1);
    const stop = p.relay?.stop;
    return stop && card && now - p.lastAt < RECENT_MS
      ? [{ key: `stop:${project}:${p.name}:${p.relay!.clock?.step}`, card, kind: 'stop' as const, text: `${project}: ${stop} The relay is stopped for you; resume it on the board.` }]
      : [];
  });
}

/** The status-bar text: what needs the owner; undefined when nothing does. */
export function countText(events: Event[]): string | undefined {
  const count = (kind: Event['kind']) => events.filter(e => e.kind === kind).length;
  const parts = [
    count('stop') ? `${count('stop')} relay stopped` : '',
    count('wait') ? `${count('wait')} waiting for you` : '',
    count('handover') ? `${count('handover')} to hand over` : '',
    count('model') ? `${count('model')} on another model` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
