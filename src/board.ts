import { detect, phaseOf, Role } from './classify';
import { Usage } from './pricing';
import { VsCodeChat } from './titles';
import type { Exemption } from './relay/exempt';
import type { RelayView } from './relay/view';
import { Changes, ChatStats } from './transcripts';

export interface Override {
  role?: Role;
  phase?: string;
}

export interface ChatCard {
  id: string;
  title: string;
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
  /** The first message carries a relay tag: the chat is part of a phase relay. */
  inRelay: boolean;
  /** Asked the owner (in a relay, or with the question tool) and has no answer yet. */
  waitingForOwner: boolean;
  wokenWhileWaiting: number;
  /** A relay message to this chat is unanswered, and the chat ended its turn: since when, and from whom. */
  awaitingReply?: { since: number; from: string };
  /** The director let this developer work past the hand-over limit. */
  exempt?: Exemption;
  /** Mid-turn: working, or a tool waits for approval. */
  turnOpen: boolean;
  /** The chat's turns: the step clock counts the time some chat of the phase is busy. */
  busy: ChatStats['busy'];
  /** Set when the chat lives in VS Code's chat window. */
  vscodeChatId?: string;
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
}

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
): Board {
  const cards = chats.filter(c => c.firstPrompt || c.calls).map(c => toCard(c, titles.get(c.id), overrides[c.id]));
  guessPhases(cards);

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

function toCard(s: ChatStats, vs: VsCodeChat | undefined, o: Override | undefined): ChatCard {
  // A tag in the first message places the chat; else the tag it checked in with; else its opening words.
  const opening = detect(s.firstPrompt);
  const found = opening.tagged || !s.checkIn ? opening : detect(s.checkIn);
  const role = o?.role ?? found.role;
  return {
    id: s.id,
    title: vs?.title ?? firstLine(s.firstPrompt) ?? s.id.slice(0, 8),
    role,
    step: s.stepStarts.at(-1)?.step ?? found.step,
    stepStarts: s.stepStarts,
    phase: o?.phase || found.phase || (found.step ? phaseOf(found.step) : undefined),
    phaseGuessed: false,
    overridden: !!(o?.role || o?.phase),
    archived: vs?.archived ?? false,
    inRelay: !!found.tagged,
    waitingForOwner: s.waitingForOwner || s.askingOwner,
    wokenWhileWaiting: s.wokenWhileWaiting,
    turnOpen: s.turnOpen,
    busy: s.busy,
    vscodeChatId: vs?.chatId,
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
  };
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

function firstLine(text: string): string | undefined {
  const line = text.split('\n').find(l => l.trim())?.trim();
  return line && line.length > 60 ? line.slice(0, 57) + '...' : line;
}

function byStart(a: ChatCard, b: ChatCard): number {
  return (a.firstAt ?? 0) - (b.firstAt ?? 0);
}
