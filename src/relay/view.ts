import * as fs from 'fs';
import * as path from 'path';
import { phaseOf } from '../classify';
import { Board, ChatCard } from '../board';
import { phaseFolder } from './phase';
import { clip, Task, taskOf } from '../task';
import { ChatStats } from '../transcripts';
import { RelayMessage } from './messages';
import { Caps, HandoverLimits, limitFor, relayLimits, Resume, StepClock } from './limits';
import { awaitingReplies, noReplyAlerts } from './replies';

/** A relay message placed on the board: its phase and both ends. */
export interface RelayEntry {
  message: RelayMessage;
  phase: string;
  from: End;
  to: End;
}

interface End {
  /** The card's transcript id, when the chat is on the board. */
  id?: string;
  /** The link VS Code opens the chat by. */
  link?: string;
  title: string;
  role: string;
}

/** One line of a phase's relay timeline. */
export interface RelayLine {
  at: number;
  from: End;
  to: End;
  kind: 'send' | 'create';
  /** The first line of the message after its header. */
  summary: string;
  changes: RelayMessage['changes'];
  cancelled: boolean;
  /** The mirrored copy, relative to the project. */
  file?: string;
}

export interface Charter {
  status: 'missing' | 'draft' | 'approved';
  /** The charter's status line as written. */
  line?: string;
  /** Review rounds allowed per plan or report. */
  rounds: number;
  /** The first sentence of the charter's "Goal" section: the directors' task. */
  goal?: Task;
  /** The caps the charter names; an absent one falls back to the owner's setting (none for cost); null is "none". */
  stepHours?: number | null;
  stepsPerRun?: number;
  costUsd?: number | null;
  /** Its Limits section still grants a context exemption or names a hard cap, both gone since 0.9.3 (copied from an old charter). */
  retiredLimits?: boolean;
  /** Relative to the project. */
  file: string;
}

export interface Alert {
  /** stop: the owner is needed; warn: worth a look. */
  level: 'stop' | 'warn';
  text: string;
  /** The relay is stopped for the owner, who may resume it from the board. */
  resumable?: boolean;
}

export interface RelayView {
  charter: Charter;
  lines: RelayLine[];
  /** Per developer chat (one step each): the plans and reports it sent. */
  steps: { title: string; sent: number }[];
  alerts: Alert[];
  /** Per card id: the titles of the chats it exchanged messages with. */
  links: Record<string, string[]>;
  caps: Caps;
  clock?: StepClock;
  /** Why the relay is stopped for the owner, if it is. */
  stop?: string;
}

/** The owner's settings the relay view applies. */
export interface RelaySettings {
  limits: HandoverLimits;
  noReplyMs: number;
  stepHours: number;
  stepsPerRun: number;
}

const DEFAULT_ROUNDS = 3;
const CACHE_TTL_MS = 5 * 60 * 1000;
/** A plan or report starts with that word after its header; the rounds alert counts only these. */
const REVIEWED = /^(plan|report)\b/i;

/** Every relay message, with its phase and both ends found on the board. */
export function relayEntries(board: Board, chats: ChatStats[]): RelayEntry[] {
  const cards = allCards(board);
  const byId = new Map(cards.map(c => [c.id, c]));
  const byChatId = new Map(cards.filter(c => c.vscodeChatId).map(c => [c.vscodeChatId!.toLowerCase(), c]));
  const out: RelayEntry[] = [];
  for (const chat of chats) {
    const sender = byId.get(chat.id);
    for (const message of chat.relay) {
      const receiver = message.toChatId ? byChatId.get(message.toChatId) : undefined;
      const phase = message.header?.phase ? phaseOf(message.header.phase) : sender?.phase;
      if (!phase || (!message.header && !sender?.inRelay)) {
        continue;
      }
      out.push({
        message,
        phase,
        from: end(sender, message.header?.from, chat.id),
        to: end(receiver, message.header?.to, message.toChatId),
      });
    }
  }
  return out.sort((a, b) => a.message.at - b.message.at);
}

/** The phase's charter, read from handoff/<phase>/charter.md. */
export function readCharter(project: string, phase: string): Charter {
  const file = `handoff/${phaseFolder(phase)}/charter.md`;
  let text: string;
  try {
    text = fs.readFileSync(path.join(project, file), 'utf8').replace(/\r/g, '');
  } catch {
    return { status: 'missing', rounds: DEFAULT_ROUNDS, file };
  }
  const line = /^\s*Status:\s*(.+)$/im.exec(text)?.[1].trim();
  const rounds = Number(/review rounds[^:\n]*:\s*(\d+)/i.exec(text)?.[1]) || DEFAULT_ROUNDS;
  // A goal that still holds the template's "<...>" is not written yet.
  const goal = section(text, 'goal');
  return {
    status: line && /^approved\b/i.test(line) ? 'approved' : 'draft', line, rounds, file,
    goal: /<[^>\n]+>/.test(goal) ? undefined : taskOf(goal),
    stepHours: cap(/time cap[^:\n]*:[ \t]*(.*)/i.exec(text)?.[1], /^([\d,]+(?:\.\d+)?)\s*(h|hours?|m|mins?|minutes?)\b/i, m => number(m[1])! / (/^m/i.test(m[2]) ? 60 : 1)),
    stepsPerRun: number(/steps per run[^:\n]*:\s*(\d+)/i.exec(text)?.[1]),
    retiredLimits: /\bexemption\b|\bhard cap\b/i.test(section(text, 'limits')),
    costUsd: cap(/cost cap[^:\n]*:[ \t]*(.*)/i.exec(text)?.[1], /^\$\s*([\d,]+(?:\.\d+)?)|^([\d,]+(?:\.\d+)?)\s*(?:dollars?|usd)\b/i, m => number(m[1] ?? m[2])!),
  };
}

/** A "## <name>" section's text, comments left out. */
function section(text: string, name: string): string {
  return (new RegExp(String.raw`^#+\s*${name}\b.*\n([\s\S]*?)(?=^#|(?![\s\S]))`, 'im').exec(text)?.[1] ?? '').replace(/<!--[\s\S]*?-->/g, '');
}

/** A cap's value: "none" (or "no ...") is null, an amount in the pattern's units is read, anything else is undefined. */
function cap(value: string | undefined, pattern: RegExp, read: (m: RegExpExecArray) => number): number | null | undefined {
  if (/^(none|no)\b/i.test(value ?? '')) {
    return null;
  }
  const m = pattern.exec(value?.trim() ?? '');
  return m ? read(m) : undefined;
}

function number(text: string | undefined): number | undefined {
  return text === undefined ? undefined : Number(text.replace(/,/g, ''));
}

/** The relay view of every phase that has relay messages or a charter. */
export function relayViews(
  board: Board,
  entries: RelayEntry[],
  files: Map<string, string>,
  charterOf: (phase: string) => Charter,
  settings: RelaySettings,
  now = Date.now(),
  resumes: Record<string, Resume> = {},
): Map<string, RelayView> {
  const views = new Map<string, RelayView>();
  for (const group of board.phases) {
    const mine = entries.filter(e => e.phase === group.name);
    const charter = charterOf(group.name);
    if (!mine.length && charter.status === 'missing') {
      continue;
    }
    const cards = Object.values(group.columns).flat();
    awaitingReplies(cards, mine);
    for (const director of group.columns.director) {
      director.task = charter.goal ?? director.task;
    }
    const steps = group.columns.developer.map(dev => ({
      title: dev.title,
      sent: mine.filter(e => e.from.id === dev.id && e.to.role === 'director' && !e.message.cancelled && REVIEWED.test(summary(e.message.text))).length,
    }));
    // The charter's caps win: the chats read the charter, not the settings.
    const caps: Caps = {
      stepHours: charter.stepHours === null ? undefined : charter.stepHours ?? settings.stepHours,
      stepsPerRun: charter.stepsPerRun ?? settings.stepsPerRun,
      costUsd: charter.costUsd ?? undefined,
    };
    const { clock, stop } = relayLimits(group, caps, resumes[group.name], now);
    // An archived chat is done: it raises no alert, as it shows in no status row.
    const live = cards.filter(c => !c.archived);
    views.set(group.name, {
      charter,
      lines: mine.map(e => ({
        at: e.message.at,
        from: e.from,
        to: e.to,
        kind: e.message.kind,
        summary: summary(e.message.text),
        changes: e.message.changes,
        cancelled: e.message.cancelled,
        file: files.get(e.message.key),
      })),
      steps,
      alerts: [
        ...(stop ? [{ level: 'stop' as const, text: `${stop} The relay is stopped for you.`, resumable: true }] : []),
        ...alerts(live, mine, charter, steps.filter((_, i) => !group.columns.developer[i].archived), settings, now),
        ...noReplyAlerts(live, now, settings.noReplyMs),
      ],
      links: links(mine),
      caps,
      clock,
      stop,
    });
  }
  return views;
}

function alerts(cards: ChatCard[], entries: RelayEntry[], charter: Charter, steps: RelayView['steps'], { limits }: RelaySettings, now: number): Alert[] {
  const out: Alert[] = [];
  if (entries.length && charter.status !== 'approved') {
    out.push({ level: 'stop', text: `Chats are messaging each other, but the charter is ${charter.status === 'missing' ? 'missing' : 'not marked approved'}.` });
  }
  for (const c of cards) {
    if (c.waitingForOwner) {
      const cold = c.lastCallAt !== undefined && now - c.lastCallAt > CACHE_TTL_MS;
      out.push({ level: 'stop', text: `${c.title} waits for your answer${cold ? ' (cache cold: your answer re-reads the whole chat)' : ''}.` });
    }
    if (c.wokenWhileWaiting) {
      out.push({ level: 'warn', text: `${c.title} got ${c.wokenWhileWaiting} chat message(s) while waiting for you; check it did not act on them.` });
    }
    if (c.contextNow >= limitFor(limits, c.role)) {
      out.push({ level: 'warn', text: `${c.title} is past the size limit (${Math.round(c.contextNow / 1000)}k); it should hand over.` });
    }
  }
  if (charter.retiredLimits) {
    out.push({ level: 'warn', text: 'The charter still mentions a context exemption or a hard cap. Neither exists any more: every chat hands over at its role\'s limit. Rewrite that line from the template.' });
  }
  // A step's plan and report may each take the charter's rounds.
  for (const s of steps.filter(s => s.sent > 2 * charter.rounds)) {
    out.push({ level: 'stop', text: `${s.title} sent ${s.sent} plans and reports; the charter allows ${charter.rounds} review rounds for each.` });
  }
  return out;
}

function links(entries: RelayEntry[]): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  const add = (a: End, b: End) => {
    if (a.id) {
      (out[a.id] ??= new Set()).add(b.title);
    }
  };
  for (const e of entries) {
    add(e.from, e.to);
    add(e.to, e.from);
  }
  return Object.fromEntries(Object.entries(out).map(([id, titles]) => [id, [...titles]]));
}

function end(card: ChatCard | undefined, headerRole: string | undefined, chatId: string | undefined): End {
  return card
    ? { id: card.id, link: card.vscodeLink, title: card.title, role: card.role }
    : { link: chatId && `agent-host-session://ahp-session/${chatId}`, title: headerRole ? `a ${headerRole} chat` : 'another chat', role: headerRole ?? 'other' };
}

function summary(text: string): string {
  const body = text.split('\n').slice(/^\s*\[[^\]]*\]/.test(text) ? 1 : 0);
  const line = body.find(l => l.trim())?.trim() ?? '';
  return clip(line, 120);
}

function allCards(board: Board): ChatCard[] {
  return [...board.unsorted, ...board.phases.flatMap(p => Object.values(p.columns).flat())];
}
