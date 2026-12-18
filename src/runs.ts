/**
 * Background commands and timer wake-ups, read from a chat's transcript (B1c
 * probe): a run starts with a background tool call whose result carries its
 * task id, and ends with the task notification Claude Code queues for the
 * chat, written even while a Stop hook holds the turn. A chat the agent host
 * releases loses both its runs and its timers, so the Stop hook keeps a chat
 * awake while either is pending.
 */

export interface Run {
  taskId: string;
  command: string;
  /** The call's description, which may name its usual minutes: "Full suite (~10 min)". */
  label: string;
  startedAt: number;
  outputFile?: string;
  endedAt?: number;
  /** completed, failed, killed, stopped (the chat was released while it ran), or stopped by the chat (TaskStop). */
  status?: string;
}

/** A ScheduleWakeup timer not yet due. */
export interface Wakeup {
  prompt: string;
  setAt: number;
  due: number;
}

/** A completed run in the project's history: its command and how long it took. */
export interface Completed {
  taskId: string;
  command: string;
  minutes: number;
}

/** Runs and timers that keep the chat awake now. */
export interface Held {
  runs: Run[];
  wakeup?: Wakeup;
}

/** Without a named or past time: the median of ZombieRTS2's background runs of 3 minutes or more (B1 research, wake.md). */
export const DEFAULT_MINUTES = 10;
/** Past the usual time plus half again, the board raises an alert: full suites measured 8.2 to 13 minutes around 10. */
export const ALERT_FACTOR = 1.5;
/** The hold ends at twice the estimate, so a hung run does not keep a chat calling the model. */
export const LIMIT_FACTOR = 2;
/** And at an hour whatever the estimate: ScheduleWakeup's own longest delay. */
export const HOLD_CAP_MIN = 60;
/** History entries kept per project. */
const HISTORY_SIZE = 50;
/** Runs per command the usual time is the median of. */
const USUAL_OF = 5;
const BACKGROUND_TOOLS = new Set(['Bash', 'PowerShell']);
const INTERRUPTED = /^\[Request interrupted/;
/** A run the chat stopped with TaskStop, which queues no notification (B1j). */
const STOPPED_BY_CHAT = 'stopped by the chat';

/** Fed row by row by a chat's transcript reader. */
export class RunLog {
  readonly runs: Run[] = [];
  wakeup?: Wakeup;
  /** The owner's latest Stop: runs and timers set before it are not held. */
  interruptedAt?: number;
  private calls = new Map<string, { name: string; input: any }>();
  /** Notices queued before their run registered: a quick run can end first (B1k). */
  private early = new Map<string, { text: string; at: number }>();

  /** A transcript row; prompt: the owner's words in it, if any. */
  row(r: any, at: number, prompt: string): void {
    if (!Number.isNaN(at) && this.wakeup && at >= this.wakeup.due) {
      this.wakeup = undefined;
    }
    if (r.type === 'queue-operation' && r.operation === 'enqueue') {
      this.ended(String(r.content ?? ''), at);
      return;
    }
    const content = r.message?.content;
    for (const c of Array.isArray(content) ? content : []) {
      if (r.type === 'assistant' && c?.type === 'tool_use') {
        this.calls.set(c.id, { name: c.name, input: c.input ?? {} });
      } else if (r.type === 'user' && c?.type === 'tool_result') {
        this.result(r, c, at);
      }
    }
    if (INTERRUPTED.test(prompt)) {
      this.interruptedAt = at;
    }
  }

  private result(r: any, c: any, at: number): void {
    const call = this.calls.get(c.tool_use_id);
    this.calls.delete(c.tool_use_id);
    const text = typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? '');
    const taskId = r.toolUseResult?.backgroundTaskId;
    if (call && BACKGROUND_TOOLS.has(call.name) && call.input.run_in_background && taskId) {
      this.runs.push({
        taskId, command: String(call.input.command ?? ''), label: String(call.input.description ?? ''), startedAt: at,
        outputFile: /Output is being written to: (.+?)\. You will/.exec(text)?.[1],
      });
      const early = this.early.get(taskId);
      if (early) {
        this.early.delete(taskId);
        this.ended(early.text, early.at);
      }
    }
    // Only a stop that worked carries the structured task id; a failed one is an error with a string result (B1j probe).
    const stopId = call?.name === 'TaskStop' && !c.is_error && r.toolUseResult?.task_id;
    const stopped = stopId && this.runs.find(x => x.taskId === stopId && x.endedAt === undefined);
    if (stopped) {
      stopped.endedAt = at;
      stopped.status = STOPPED_BY_CHAT;
    }
    const delay = call?.name === 'ScheduleWakeup' && /\(in (\d+)s\)/.exec(text);
    if (delay) {
      this.wakeup = { prompt: String(call.input.prompt ?? ''), setAt: at, due: at + Number(delay[1]) * 1000 };
    }
  }

  private ended(text: string, at: number): void {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1];
    const run = id && this.runs.find(r => r.taskId === id);
    if (run) {
      run.endedAt = at;
      run.status = /<status>([^<]+)<\/status>/.exec(text)?.[1];
    } else if (id) {
      this.early.set(id, { text, at });
    }
  }
}

/** Commands differ only in spacing: the same command. */
function commandKey(command: string): string {
  return command.replace(/\s+/g, ' ').trim();
}

/**
 * How long a run usually takes: the minutes its description names, else the
 * median of the last runs of its command, else the default.
 */
export function estimate(run: Run, history: Completed[]): { minutes: number; source: 'named' | 'usual' | 'default' } {
  const named = /(\d+(?:\.\d+)?)\s*(?:min|minutes?)\b/i.exec(run.label);
  if (named) {
    return { minutes: Number(named[1]), source: 'named' };
  }
  const key = commandKey(run.command);
  const past = history.filter(h => commandKey(h.command) === key).slice(-USUAL_OF).map(h => h.minutes).sort((a, b) => a - b);
  return past.length ? { minutes: past[Math.floor(past.length / 2)], source: 'usual' } : { minutes: DEFAULT_MINUTES, source: 'default' };
}

/** When the hold of a running run ends whatever happens: twice its estimate, at most the cap. */
export function holdLimit(run: Run, history: Completed[]): number {
  return run.startedAt + Math.min(LIMIT_FACTOR * estimate(run, history).minutes, HOLD_CAP_MIN) * 60000;
}

/** The runs and timer that keep a chat awake at this time. */
export function heldNow(s: { runs: Run[]; wakeup?: Wakeup; interruptedAt?: number }, history: Completed[], now: number): Held {
  const since = s.interruptedAt ?? -Infinity;
  return {
    runs: s.runs.filter(r => r.endedAt === undefined && r.startedAt > since && now < holdLimit(r, history)),
    wakeup: s.wakeup && s.wakeup.setAt > since && now < s.wakeup.due ? s.wakeup : undefined,
  };
}

/** The history with the runs that completed added once each; the same list when nothing is new. */
export function recordCompleted(history: Completed[], runs: Run[]): Completed[] {
  const known = new Set(history.map(h => h.taskId));
  const added = runs.filter(r => r.status === 'completed' && r.endedAt !== undefined && !known.has(r.taskId))
    .map(r => ({ taskId: r.taskId, command: r.command, minutes: Math.round((r.endedAt! - r.startedAt) / 6000) / 10 }));
  return added.length ? [...history, ...added].slice(-HISTORY_SIZE) : history;
}

/** A run's name in a message. */
export function runName(run: Run): string {
  return `"${run.label || run.command}" (task ${run.taskId})`;
}

/** What the owner pastes into a chat whose run should have ended, or was stopped when the chat was released. */
export function wakePrompt(run: Run): string {
  const what = run.status === 'stopped' || run.status === 'killed'
    ? 'was stopped when this chat was released'
    : 'is past its expected finish';
  return `[Agent Organizer] Your background run ${runName(run)}, started ${clock(run.startedAt)}, ${what}. `
    + `Read its output${run.outputFile ? `: ${run.outputFile}` : ''}. If it was stopped or is incomplete, or a command of yours is refused once, `
    + 'run it again in the background and end your turn. Then carry on with your step.';
}

/** What the owner pastes into a chat whose timer died with it. */
export function timerPrompt(w: Wakeup): string {
  return `[Agent Organizer] Your wake-up due at ${clock(w.due)} was missed while this chat was released. Its prompt was: ${w.prompt}`;
}

/** A time of day, as the owner's clock shows it. */
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
