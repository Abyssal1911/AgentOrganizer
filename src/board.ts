import { detect, parseHeader, phaseOf, Role } from './classify';
import { chatIdOf } from './relay/messages';
import { Usage } from './pricing';
import { VsCodeChat } from './titles';
import type { RelayView } from './relay/view';
import { Changes, ChatStats } from './transcripts';
import { Completed, estimate, Run, Wakeup } from './runs';
import { clip, Task } from './task';

export interface Override {
  role?: Role;
  phase?: string;
}

export interface ChatCard {
  id: string;
  title: string;
  /** VS Code's own title for the chat, where the card shows another: it finds the chat in VS Code's list. */
  vscodeTitle?: string;
  /** What the chat was asked to do: its latest step prompt's, else its first message's; a relay director's is the phase goal. */
  task?: Task;
  role: Role;
  /** The step the chat works on now: the latest step prompt, else its first message's. */
  step?: string;
  /** Every step the chat was given, oldest first, with when its prompt came. */
  stepStarts: ChatStats['stepStarts'];
  phase?: string;
  /** The phase came from time overlap with a developer chat, not from the chat itself. */
  phaseGuessed: boolean;
  overridden: boolean;
  archived: boolean;
  /** A Codex chat: the card names what the relay cannot enforce there. */
  codex?: boolean;
  /** A director or auditor changed project files outside its phase's handoff folder (any file, with no phase). */
  editedProject: boolean;
  /** The first message carries a relay tag: the chat is part of a phase relay. */
  inRelay: boolean;
  /** Asked the owner (in a relay, or with the question tool) and has no answer yet. */
  waitingForOwner: boolean;
  wokenWhileWaiting: number;
  /** A relay message to this chat is unanswered, and the chat ended its turn: since when, and from whom. */
  awaitingReply?: { since: number; from: string };
  /** Mid-turn: working, or a tool waits for approval. */
  turnOpen: boolean;
  /** The chat's turns: the step clock counts the time some chat of the phase is busy. */
  busy: ChatStats['busy'];
  /** Set when the chat lives in VS Code's chat window: its own id, a sub-chat's too. */
  vscodeChatId?: string;
  /** The link VS Code opens the chat by; a sub-chat's names its parent session and ?chat=. */
  vscodeLink?: string;
  /** The chat that set this one up: the VS Code chat id in its first message's reply-to link. */
  replyTo?: string;
  model?: string;
  firstAt?: number;
  lastAt?: number;
  lastCallAt?: number;
  calls: number;
  contextNow: number;
  contextPeak: number;
  totals: Usage;
  costUsd: number;
  changes: Changes;
  /** Background runs going on, or stopped with the chat silent since, with their usual minutes. */
  runs: CardRun[];
  /** A timer wake-up not yet seen to fire. */
  wakeup?: Wakeup;
}

export interface CardRun extends Run {
  minutes: number;
  source: 'named' | 'usual' | 'default';
}

/** A chat that writes this long after a stopped notice has taken it in. */
const STOPPED_SEEN_MS = 60000;

export type Column = 'director' | 'developer' | 'auditor';
export const COLUMNS: Column[] = ['director', 'developer', 'auditor'];

export interface PhaseGroup {
  name: string;
  steps: string[];
  lastAt: number;
  costUsd: number;
  columns: Record<Column, ChatCard[]>;
  /** Set when the phase runs as a relay of VS Code chats. */
  relay?: RelayView;
}

export interface Board {
  phases: PhaseGroup[];
  /** Chats with no role or no phase. */
  unsorted: ChatCard[];
  costUsd: number;
}

export function buildBoard(
  chats: ChatStats[],
  titles: Map<string, VsCodeChat>,
  overrides: Record<string, Override>,
  history: Completed[] = [],
): Board {
  const cards = chats.filter(c => c.firstPrompt || c.calls).map(c => toCard(c, titles.get(c.id), overrides[c.id], history));
  guessPhases(cards);
  nameCards(cards, titles);

  const phases = new Map<string, PhaseGroup>();
  const unsorted: ChatCard[] = [];
  for (const card of cards) {
    if (card.role === 'other' || !card.phase) {
      unsorted.push(card);
      continue;
    }
    let group = phases.get(card.phase);
    if (!group) {
      group = { name: card.phase, steps: [], lastAt: 0, costUsd: 0, columns: { director: [], developer: [], auditor: [] } };
      phases.set(card.phase, group);
    }
    group.columns[card.role].push(card);
    group.lastAt = Math.max(group.lastAt, card.lastAt ?? 0);
    group.costUsd += card.costUsd;
    for (const step of [...card.stepStarts.map(s => s.step), card.step]) {
      // An auditor's number is not a step.
      if (step && !/^\d+$/.test(step) && !group.steps.includes(step)) {
        group.steps.push(step);
      }
    }
  }
  for (const group of phases.values()) {
    group.steps.sort();
    for (const column of COLUMNS) {
      group.columns[column].sort(byStart);
    }
  }
  return {
    phases: [...phases.values()].sort((a, b) => b.lastAt - a.lastAt),
    unsorted: unsorted.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)),
    costUsd: cards.reduce((sum, c) => sum + c.costUsd, 0),
  };
}

/** What the card's Open button does: open the chat, else show its last reply, else say it has neither. */
export function openAction(card: ChatCard, lastReply: string | undefined): { link: string } | { reply: string } | { none: true } {
  return card.vscodeLink ? { link: card.vscodeLink } : lastReply ? { reply: lastReply } : { none: true };
}

/** The link VS Code opens a chat by, measured in B2c: a sub-chat's is its session's with ?chat=<its id>. */
function chatLink(vs: VsCodeChat | undefined): string | undefined {
  const base = 'agent-host-session://ahp-session/';
  return !vs?.chatId ? undefined : vs.parentId ? `${base}${vs.parentId}?chat=${vs.chatId}` : base + vs.chatId;
}

function toCard(s: ChatStats, vs: VsCodeChat | undefined, o: Override | undefined, history: Completed[]): ChatCard {
  // A tag in the first message places the chat; else the tag it checked in with; else its opening words.
  const opening = detect(s.firstPrompt);
  const found = (opening.tagged && opening.phase) || !s.checkIn ? opening : detect(s.checkIn);
  const role = o?.role ?? found.role;
  const phase = o?.phase || found.phase || (found.step ? phaseOf(found.step) : undefined);
  return {
    id: s.id,
    title: firstLine(s.firstPrompt) ?? s.id.slice(0, 8),
    task: s.task,
    role,
    step: s.stepStarts.at(-1)?.step ?? found.step,
    stepStarts: s.stepStarts,
    phase,
    phaseGuessed: false,
    overridden: !!(o?.role || o?.phase),
    archived: vs?.archived ?? s.archived ?? false,
    codex: s.codex,
    editedProject: (role === 'director' || role === 'auditor') && s.changes.byFile.some(f => !f.file.startsWith(`handoff/${phase}/`)),
    inRelay: !!found.tagged,
    waitingForOwner: s.waitingForOwner || s.askingOwner,
    wokenWhileWaiting: s.wokenWhileWaiting,
    turnOpen: s.turnOpen,
    busy: s.busy,
    vscodeChatId: vs?.chatId,
    vscodeLink: chatLink(vs),
    replyTo: chatIdOf(parseHeader(s.firstPrompt)?.replyTo),
    model: s.model,
    firstAt: s.firstAt,
    lastAt: s.lastAt,
    lastCallAt: s.lastCallAt,
    calls: s.calls,
    contextNow: s.contextNow,
    contextPeak: s.contextPeak,
    totals: s.totals,
    costUsd: s.costUsd,
    changes: s.changes,
    // Only relay chats are held, so only theirs are listed (owner's answer, B1c).
    runs: found.tagged ? s.runs.filter(r => shownRun(r, s.lastAt ?? 0, s.interruptedAt)).map(r => ({ ...r, ...estimate(r, history) })) : [],
    wakeup: found.tagged ? s.wakeup : undefined,
  };
}

/**
 * A run is shown while it goes on, and once stopped until the chat writes again (it has seen the notice by then);
 * a run the owner's Stop ended is not shown.
 */
function shownRun(r: Run, lastAt: number, interruptedAt = -Infinity): boolean {
  return r.endedAt === undefined
    || ((r.status === 'stopped' || r.status === 'killed') && r.startedAt > interruptedAt && lastAt <= r.endedAt + STOPPED_SEEN_MS);
}

/**
 * Directors and auditors rarely name a step: they take the phase of the
 * developer chat they overlap most in time.
 */
function guessPhases(cards: ChatCard[]): void {
  const developers = cards.filter(c => c.role === 'developer' && c.phase);
  for (const card of cards) {
    if (card.phase || (card.role !== 'director' && card.role !== 'auditor')) {
      continue;
    }
    let best = 0;
    for (const dev of developers) {
      const overlap = Math.min(card.lastAt ?? 0, dev.lastAt ?? 0) - Math.max(card.firstAt ?? 0, dev.firstAt ?? 0);
      if (overlap > best) {
        best = overlap;
        card.phase = dev.phase;
        card.phaseGuessed = true;
      }
    }
  }
}

/**
 * The owner's own title wins; else role, phase and step; else VS Code's title;
 * else role and phase; else the first line toCard set. Cards of one phase that
 * would show the same title (successive directors, a successor) are told apart
 * by their first message: " (2)", " (3)". A new chat comes last, and an
 * archived one keeps its place, so the numbers hold.
 */
function nameCards(cards: ChatCard[], titles: Map<string, VsCodeChat>): void {
  const seen = new Map<string, number>();
  for (const card of [...cards].sort((a, b) => byStart(a, b) || a.id.localeCompare(b.id))) {
    const vs = titles.get(card.id);
    const role = card.phase && card.role !== 'other' ? `${card.phase} ${card.role}` : undefined;
    if (vs?.title && vs.titleSource !== 'auto' && vs.titleSource !== 'agent') {
      card.title = vs.title;
    } else {
      const title = derivedTitle(card, role) ?? vs?.title ?? role ?? card.title;
      const twin = role ? (seen.get(`${card.phase}\n${title}`) ?? 0) + 1 : 1;
      seen.set(`${card.phase}\n${title}`, twin);
      card.title = title + (twin > 1 ? ` (${twin})` : '');
    }
    if (vs?.title && vs.title !== card.title) {
      card.vscodeTitle = vs.title;
    }
  }
}

/** Role, phase and step: "A2 developer: A2f", "A2 auditor 2", "A2 director". */
function derivedTitle(card: ChatCard, role: string | undefined): string | undefined {
  // A step equal to the phase (an old relay header, "We are starting step U1") names no step.
  const step = card.role === 'auditor' ? card.step?.match(/^\d+$/)?.[0]
    : card.role === 'developer' && card.step !== card.phase ? card.step : undefined;
  return card.role === 'director' ? role : role && step && `${role}${card.role === 'developer' ? ':' : ''} ${step}`;
}

function firstLine(text: string): string | undefined {
  const line = text.split('\n').find(l => l.trim())?.trim();
  return line && clip(line, 60);
}

function byStart(a: ChatCard, b: ChatCard): number {
  return (a.firstAt ?? 0) - (b.firstAt ?? 0);
}
