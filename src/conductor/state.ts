import * as fs from 'fs';
import * as path from 'path';
import { AgentRole, Recipient } from './protocol';

export type RunStatus = 'working' | 'waiting' | 'stopped' | 'done' | 'error';

/** A message waiting for the owner's approval before it goes anywhere. */
export interface Pending {
  id: number;
  from: Recipient;
  to: Recipient;
  newSession: boolean;
  text: string;
  /** The director's commentary for the owner. */
  note: string;
  /** The sender's full reply, relative to the project. */
  file: string;
  phaseDone: boolean;
}

/** An approved message the conductor delivers next. */
export interface Delivery {
  from: Recipient;
  to: AgentRole;
  text: string;
  newSession: boolean;
  /** The sender's saved reply, when the text is (an edit of) it. */
  file?: string;
}

export interface SessionRef {
  role: AgentRole;
  id: string;
  startedAt: number;
}

/** Written only by the conductor. */
export interface PhaseState {
  version: 1;
  phase: string;
  project: string;
  status: RunStatus;
  activity: string;
  pid?: number;
  startedAt: number;
  updatedAt: number;
  /** The live session of each role. */
  current: Partial<Record<AgentRole, string>>;
  sessions: SessionRef[];
  /** Number of the last message file. */
  counter: number;
  deliveries: number;
  costUsd: number;
  pending?: Pending;
  delivery?: Delivery;
}

/** Written only by the organizer, consumed by the conductor. */
export interface Decision {
  pendingId: number;
  action: 'send' | 'stop' | 'finish';
  to?: AgentRole;
  text?: string;
  newSession?: boolean;
  /** The text is the owner's own message, not (an edit of) the pending one. */
  composed?: boolean;
  /** Stop the agent that is working, then send this. */
  interrupt?: boolean;
}

/** The run window's switches, read by the conductor before each step. */
export interface Control {
  /** Send agent-to-agent messages without waiting for the owner. */
  autoApprove: boolean;
  /** Even in auto mode, wait for the owner at each new step prompt. */
  pauseAtNewStep: boolean;
  /** Model per role; unset roles use the default. */
  models: Partial<Record<AgentRole, string>>;
}

export function readControl(dir: string): Control {
  const c = readJson<Partial<Control>>(path.join(dir, 'control.json')) ?? {};
  return { autoApprove: c.autoApprove ?? false, pauseAtNewStep: c.pauseAtNewStep ?? true, models: c.models ?? {} };
}

export function writeControl(dir: string, control: Control): void {
  writeJson(path.join(dir, 'control.json'), control);
}

export function phaseDir(project: string, phase: string): string {
  return path.join(project, 'handoff', phase);
}

export function safePhase(phase: string): string {
  return phase.trim().replace(/[^A-Za-z0-9_.-]/g, '-');
}

export function readState(dir: string): PhaseState | undefined {
  return readJson<PhaseState>(path.join(dir, 'state.json'));
}

export function writeState(dir: string, state: PhaseState): void {
  state.updatedAt = Date.now();
  writeJson(path.join(dir, 'state.json'), state);
}

export function writeDecision(dir: string, decision: Decision): void {
  writeJson(path.join(dir, 'decision.json'), decision);
}

/** Reads and removes the owner's decision, if one is waiting. */
export function takeDecision(dir: string): Decision | undefined {
  const file = path.join(dir, 'decision.json');
  const decision = readJson<Decision>(file);
  if (decision) {
    fs.rmSync(file, { force: true });
  }
  return decision;
}

/** The owner's waiting decision, left in place. */
export function peekDecision(dir: string): Decision | undefined {
  return readJson<Decision>(path.join(dir, 'decision.json'));
}

/** Every phase run in a project, newest first. */
export function listRuns(project: string): PhaseState[] {
  const root = path.join(project, 'handoff');
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  return names
    .map(n => readState(path.join(root, n)))
    .filter((s): s is PhaseState => !!s)
    .sort((a, b) => b.startedAt - a.startedAt);
}

export function isAlive(pid: number | undefined): boolean {
  if (!pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/** Write then rename, so a reader never sees half a file. */
function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
