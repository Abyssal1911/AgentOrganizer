import type { ChatCard, PhaseGroup } from '../board';
import { stepBase } from '../classify';

/** The size in tokens at which a chat of each role is told to hand over. */
export interface HandoverLimits {
  director: number;
  developer: number;
  auditor: number;
}

/** The only copy of the defaults in code; package.json repeats them for the Settings page (a test keeps the two equal). */
export const DEFAULT_LIMITS: HandoverLimits = { director: 150000, developer: 250000, auditor: 250000 };

/** The setting of each role's limit; the developer's is the general one, for chats outside a role too. */
const LIMIT_SETTINGS: Record<keyof HandoverLimits, string> = { director: 'directorLimitTokens', developer: 'limitTokens', auditor: 'auditorLimitTokens' };

/** Past its limit, a chat is told again at each further this many tokens. */
export const REMIND_TOKENS = 100000;

/** The owner's hand-over limits, from the settings. */
export function handoverLimits(config: { get<T>(key: string, fallback: T): T }): HandoverLimits {
  const limits = { ...DEFAULT_LIMITS };
  for (const role of Object.keys(limits) as (keyof HandoverLimits)[]) {
    limits[role] = config.get<number>(LIMIT_SETTINGS[role], DEFAULT_LIMITS[role]);
  }
  return limits;
}

/** A chat's hand-over limit by its role; a chat outside a role gets the developer's. */
export function limitFor(limits: HandoverLimits, role: string | undefined): number {
  return role === 'director' || role === 'auditor' ? limits[role] : limits.developer;
}

/** The caps a phase runs under: the charter's, else the owner's settings. */
export interface Caps {
  /** None when the charter says "Time cap: none". */
  stepHours?: number;
  stepsPerRun: number;
  /** None when the charter names no dollar amount. */
  costUsd?: number;
}

/** The owner's Resume after a stop: the step it lets finish, and when. */
export interface Resume {
  step: string;
  at: number;
}

/** The current step's active time against its cap. */
export interface StepClock {
  step: string;
  activeMs: number;
  capMs?: number;
}

/**
 * The phase's current step and when it began: the latest step code a developer
 * chat of the phase was given. A successor carrying the same code, or no code
 * (an old-format header gives the phase name), continues the step, so a
 * hand-over keeps its clock and its Resume. Turning quick, or back, does too.
 */
export function currentStep(group: PhaseGroup): Resume | undefined {
  const starts = group.columns.developer.flatMap(c => c.stepStarts.length
    ? c.stepStarts
    : c.step && c.firstAt !== undefined ? [{ step: c.step, at: c.firstAt }] : []);
  let current: Resume | undefined;
  for (const start of starts.sort((a, b) => a.at - b.at)) {
    if (!current || (stepBase(start.step) !== stepBase(current.step) && start.step !== group.name)) {
      current = start;
    }
  }
  return current;
}

/**
 * Time since `from` during which at least one of the chats was mid-turn. A
 * wait for the owner pauses it by itself: every chat has ended its turn.
 */
export function activeMs(cards: ChatCard[], from: number, now: number): number {
  const spans = cards.flatMap(c => c.busy)
    .map(b => [Math.max(b.from, from), Math.min(b.to ?? now, now)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of spans) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
}

/**
 * The current step's clock, and the reason the relay stops for the owner, if
 * any: the step past its time cap, or the phase past its cost cap. A Resume
 * of the current step restarts its clock and lets it finish over the cost
 * cap; the next step is checked again.
 */
export function relayLimits(group: PhaseGroup, caps: Caps, resume: Resume | undefined, now: number): { clock?: StepClock; stop?: string } {
  const step = currentStep(group);
  if (!step) {
    return {};
  }
  const resumed = resume?.step === step.step && resume.at >= step.at ? resume : undefined;
  const capMs = caps.stepHours === undefined ? undefined : caps.stepHours * 3600 * 1000;
  const clock = { step: step.step, activeMs: activeMs(Object.values(group.columns).flat(), resumed?.at ?? step.at, now), capMs };
  let stop: string | undefined;
  if (capMs !== undefined && clock.activeMs > capMs) {
    stop = `Step ${step.step} has run ${duration(clock.activeMs)} of active time, past its ${caps.stepHours}-hour cap.`;
  } else if (caps.costUsd !== undefined && group.costUsd >= caps.costUsd && !resumed) {
    stop = `Phase ${group.name} has cost $${group.costUsd.toFixed(2)} at list price, past its $${caps.costUsd.toFixed(2)} cap.`;
  }
  return { clock, stop };
}

export function duration(ms: number): string {
  const m = Math.floor(ms / 60000);
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
