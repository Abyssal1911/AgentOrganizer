import { editOf, FileEdit } from './edits';
import { JsonlTail } from './jsonl';
import { contextOf, costOf, Usage, zeroUsage } from './pricing';
import { parseHeader, promptStep, stepBase } from './classify';
import { RelayLog, RelayMessage } from './relay/messages';
import { Run, RunLog, Wakeup } from './runs';
import { TurnState } from './turns';
import { Task, taskOf } from './task';

/** Lines changed by the chat's own edit tools in files inside its project. */
export interface Changes {
  added: number;
  removed: number;
  files: number;
  /** Per file, most lines changed first. */
  byFile: FileEdit[];
}

export function noChanges(): Changes {
  return { added: 0, removed: 0, files: 0, byFile: [] };
}

export interface ChatStats {
  id: string;
  file: string;
  firstPrompt: string;
  firstAt?: number;
  lastAt?: number;
  /** When the latest model call was sent: the prompt cache's clock starts here. */
  lastCallAt?: number;
  model?: string;
  calls: number;
  /** Tokens the model read on the latest call: the chat's current size. */
  contextNow: number;
  contextPeak: number;
  totals: Usage;
  costUsd: number;
  lastReply: string;
  changes: Changes;
  /** Messages this chat sent to other chats. */
  relay: RelayMessage[];
  /** The chat asked the owner in a relay and has no answer yet. */
  waitingForOwner: boolean;
  /** Relay messages that reached the chat while it waited for the owner. */
  wokenWhileWaiting: number;
  /** Mid-turn: a model call or a tool is running, or a tool waits for approval. */
  turnOpen: boolean;
  /** Waiting in the AskUserQuestion tool. */
  askingOwner: boolean;
  /** A tag the chat wrote at the start of a reply, such as "[Z2 director]". */
  checkIn: string;
  /** Each prompt that opened a new step ("Step X:", or a relay header with a new code), oldest first. */
  stepStarts: { step: string; at: number }[];
  task?: Task;
  /** The chat's turns, oldest first; the open turn has no end yet. */
  busy: { from: number; to?: number }[];
  /** Background commands the chat started, oldest first. */
  runs: Run[];
  /** A timer wake-up not yet due, or due with nothing written since. */
  wakeup?: Wakeup;
  /** The owner's latest Stop in this chat. */
  interruptedAt?: number;
  /** Its log was moved to the archive (a Codex chat); VS Code's own flag wins when it has one. */
  archived?: boolean;
  /** A Codex chat, read from Codex's own log. */
  codex?: boolean;
}

interface Call {
  model: string;
  usage: Usage;
  /** A subagent's call: counted in tokens and cost only. */
  folded?: boolean;
}

/** One log file of a chat. */
export interface LogSource {
  file: string;
  /** Makes a fresh reader that turns the file's rows into transcript rows; Claude Code's need none. */
  reader?: () => (row: any) => any[];
  /** A subagent's log: its calls count in the chat's tokens and cost only. */
  folded?: boolean;
}

interface Part {
  source: LogSource;
  tail: JsonlTail;
  read: (row: any) => any[];
}

/**
 * One chat's transcript, read incrementally: each update() reads only the
 * bytes appended since the last one. A chat may span several files, read in
 * order (a Codex chat's segments and subagents).
 */
export class ChatLog {
  private parts: Part[] = [];
  private calls = new Map<string, Call>();
  private lastCallId?: string;
  private replyCallId?: string;
  private replyParts: string[] = [];
  private lastInputAt?: number;
  private fileEdits = new Map<string, FileEdit>();
  private relay: RelayLog;
  private turn = new TurnState();
  private runs = new RunLog();
  readonly stats: ChatStats;

  constructor(private readonly sources: string | LogSource[], id: string) {
    this.openParts();
    this.relay = new RelayLog(id);
    this.stats = {
      id, file: this.parts[0]?.source.file ?? '', firstPrompt: '', calls: 0, contextNow: 0, contextPeak: 0,
      totals: zeroUsage(), costUsd: 0, lastReply: '', changes: noChanges(),
      relay: [], waitingForOwner: false, wokenWhileWaiting: 0, turnOpen: false, askingOwner: false, checkIn: '', stepStarts: [], busy: [], runs: [],
    };
  }

  /** Returns true when the transcript changed. */
  update(): boolean {
    const reads = this.parts.map(p => p.tail.read());
    if (reads.some(r => r?.reset)) {
      // A file was rewritten from scratch: read every file again.
      this.reset();
      return this.update() || true;
    }
    if (!reads.some(r => r)) {
      return false;
    }
    reads.forEach((r, i) => r?.rows.forEach(row => this.ingestRaw(this.parts[i], row)));
    this.summarize();
    return true;
  }

  /** Feeds raw text of the first file; a trailing incomplete line waits for more. */
  ingest(text: string): void {
    const part = this.parts[0];
    part.tail.parse(text).forEach(row => this.ingestRaw(part, row));
    this.summarize();
  }

  private openParts(): void {
    const sources = typeof this.sources === 'string' ? [{ file: this.sources }] : this.sources;
    this.parts = sources.map(source => ({ source, tail: new JsonlTail(source.file), read: source.reader?.() ?? (row => [row]) }));
  }

  private ingestRaw(part: Part, raw: any): void {
    for (const r of part.read(raw)) {
      if (!part.source.folded) {
        this.ingestRow(r);
      } else if (r.type === 'assistant') {
        this.ingestAssistant(r.message, NaN, true);
      }
    }
  }

  private ingestRow(r: any): void {
    if (r.isSidechain) {
      return;
    }
    const at = r.timestamp ? Date.parse(r.timestamp) : NaN;
    if (!Number.isNaN(at)) {
      this.stats.firstAt ??= at;
      this.stats.lastAt = Math.max(this.stats.lastAt ?? at, at);
    }
    this.runs.row(r, at, r.type === 'user' ? promptText(r.message?.content) : '');
    if (r.type === 'user') {
      // A prompt or tool result: the next model call is sent right after it.
      this.lastInputAt = Number.isNaN(at) ? this.lastInputAt : at;
      const prompt = promptText(r.message?.content);
      if (prompt && !this.stats.firstPrompt) {
        this.stats.firstPrompt = prompt;
        this.stats.task = taskOf(prompt);
      }
      this.stepStart(prompt, at);
      const edit = r.toolUseResult && typeof r.cwd === 'string' ? editOf(r.toolUseResult, r.cwd) : undefined;
      if (edit) {
        const key = edit.file.toLowerCase();
        const total = this.fileEdits.get(key) ?? { file: edit.file, added: 0, removed: 0 };
        total.added += edit.added;
        total.removed += edit.removed;
        this.fileEdits.set(key, total);
      }
      this.relay.user(r.message?.content, promptText(r.message?.content), edit);
      this.turn.user(r.message?.content, promptText(r.message?.content), at);
    } else if (r.type === 'turn') {
      this.turn.set(r.open, at);
    } else if (r.type === 'assistant' && r.message?.model !== '<synthetic>') {
      this.relay.assistant(r.message?.content, at);
      this.turn.assistant(r.message, at);
      this.ingestAssistant(r.message, at);
    }
  }

  private stepStart(prompt: string, at: number): void {
    const step = prompt ? promptStep(prompt) : undefined;
    if (step && !Number.isNaN(at) && step !== this.stats.stepStarts.at(-1)?.step) {
      this.stats.stepStarts.push({ step, at });
      // A director's steps come from its developers' messages; its task stays its own.
      // A step that turns quick, or back, is the same task.
      const before = this.stats.stepStarts.at(-2)?.step;
      if (parseHeader(prompt)?.to !== 'director' && (!before || stepBase(before) !== stepBase(step))) {
        this.stats.task = taskOf(prompt) ?? this.stats.task;
      }
    }
  }

  private ingestAssistant(m: any, at: number, folded = false): void {
    if (!m?.id || !m.usage || m.model === '<synthetic>') {
      return;
    }
    const u = m.usage;
    const usage = {
      input: u.input_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      output: u.output_tokens ?? 0,
    };
    if (folded) {
      this.calls.set(m.id, { model: m.model, usage, folded });
      return;
    }
    if (!this.calls.has(m.id)) {
      const sent = this.lastInputAt ?? (Number.isNaN(at) ? undefined : at);
      if (sent !== undefined) {
        this.stats.lastCallAt = Math.max(this.stats.lastCallAt ?? sent, sent);
      }
    }
    // Lines of one call repeat its usage; the last line has the final output count.
    this.calls.set(m.id, { model: m.model, usage });
    this.lastCallId = m.id;
    this.stats.model = m.model;
    const text = (m.content ?? [])
      .filter((c: any) => c?.type === 'text' && c.text?.trim())
      .map((c: any) => c.text.trim());
    if (text.length) {
      // The last reply is the text of the latest call that wrote any.
      if (this.replyCallId !== m.id) {
        this.replyCallId = m.id;
        this.replyParts = [];
      }
      this.replyParts.push(...text);
    }
  }

  /** The file was rewritten from scratch: forget everything read so far. */
  private reset(): void {
    this.openParts();
    this.calls.clear();
    this.lastCallId = this.replyCallId = this.lastInputAt = undefined;
    this.replyParts = [];
    this.fileEdits.clear();
    this.relay = new RelayLog(this.stats.id);
    this.turn = new TurnState();
    this.runs = new RunLog();
    Object.assign(this.stats, { firstPrompt: '', task: undefined, stepStarts: [], firstAt: undefined, lastAt: undefined, lastCallAt: undefined, model: undefined });
  }

  private summarize(): void {
    const s = this.stats;
    const totals = zeroUsage();
    let cost = 0;
    let peak = 0;
    for (const c of this.calls.values()) {
      totals.input += c.usage.input;
      totals.cacheRead += c.usage.cacheRead;
      totals.cacheWrite += c.usage.cacheWrite;
      totals.output += c.usage.output;
      cost += costOf(c.model, c.usage);
      peak = c.folded ? peak : Math.max(peak, contextOf(c.usage));
    }
    s.calls = this.calls.size;
    s.totals = totals;
    s.costUsd = cost;
    s.contextPeak = peak;
    const last = this.lastCallId ? this.calls.get(this.lastCallId) : undefined;
    s.contextNow = last ? contextOf(last.usage) : 0;
    s.relay = this.relay.messages;
    s.waitingForOwner = this.relay.waitingForOwner;
    s.wokenWhileWaiting = this.relay.wokenWhileWaiting;
    s.turnOpen = this.turn.turnOpen;
    s.askingOwner = this.turn.askingOwner;
    s.checkIn = this.turn.checkIn;
    s.busy = this.turn.busy;
    s.runs = this.runs.runs;
    s.wakeup = this.runs.wakeup;
    s.interruptedAt = this.runs.interruptedAt;
    s.lastReply = this.replyParts.join('\n\n');
    const byFile = [...this.fileEdits.values()].sort((a, b) => b.added + b.removed - a.added - a.removed);
    s.changes = {
      added: byFile.reduce((n, f) => n + f.added, 0),
      removed: byFile.reduce((n, f) => n + f.removed, 0),
      files: byFile.length,
      byFile,
    };
  }
}

/**
 * The owner's own words in a user line, or '' for tool results and
 * system-inserted text (which starts with '<').
 */
export function promptText(content: unknown): string {
  const parts = typeof content === 'string'
    ? [content]
    : Array.isArray(content)
      ? content.filter((c: any) => c?.type === 'text').map((c: any) => String(c.text ?? ''))
      : [];
  return parts.map(p => p.trim()).filter(p => p && !p.startsWith('<')).join('\n');
}
