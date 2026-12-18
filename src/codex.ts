import * as fs from 'fs';
import * as path from 'path';
import { LogSource } from './transcripts';

/**
 * Codex chats VS Code runs, read from Codex's own logs (B2a probe, B2e1):
 * ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<threadId>[_<segment>].jsonl, moved to
 * archived_sessions when the owner archives the chat. A chat spans every file named for
 * its thread, oldest first; a spawn_agent subagent writes its own file, naming its parent.
 */
export interface CodexThread {
  id: string;
  cwd: string;
  files: string[];
  subagents: { id: string; file: string }[];
  /** Its log was moved to archived_sessions. */
  archived: boolean;
}

interface Meta {
  id: string;
  cwd: string;
  /** Written by VS Code's Codex, not the plain CLI. */
  vscode: boolean;
  parent?: string;
}

const ARCHIVED = 'archived_sessions';
const INTERRUPTED = '[Request interrupted by user]';

/** Codex's log folder: $CODEX_HOME, else ~/.codex. */
export function codexHome(home: string): string {
  return process.env.CODEX_HOME || path.join(home, '.codex');
}

/** Every Codex chat VS Code runs, by thread id; each log's first line is read once. */
export class CodexIndex {
  private metas = new Map<string, Meta | undefined>();

  constructor(readonly root: string) {}

  read(): Map<string, CodexThread> {
    const files = ['sessions', ARCHIVED].flatMap(d => logsIn(path.join(this.root, d)))
      .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
    const metas = new Map(files.map(f => [f, this.metas.get(f) ?? metaOf(f)]));
    this.metas = metas;
    const parentOf = new Map([...metas.values()].filter(m => m?.parent).map(m => [m!.id, m!.parent!]));
    const threads = new Map<string, CodexThread>();
    for (const [file, m] of metas) {
      if (m && !m.parent && m.vscode) {
        const t = threads.get(m.id) ?? { id: m.id, cwd: m.cwd, files: [], subagents: [], archived: true };
        t.files.push(file);
        t.archived &&= path.basename(path.dirname(file)) === ARCHIVED;
        threads.set(m.id, t);
      }
    }
    for (const [file, m] of metas) {
      let root = m?.parent;
      // A subagent's own subagents fold into the same chat.
      for (let i = 0; root && parentOf.has(root) && i < 10; i++) {
        root = parentOf.get(root);
      }
      const t = root ? threads.get(root) : undefined;
      t?.subagents.push({ id: m!.id, file });
    }
    return threads;
  }
}

/** A thread's logs for ChatLog: its segments, then its subagents' calls. */
export function codexSources(t: CodexThread): LogSource[] {
  return [
    ...t.files.map(file => ({ file, reader: () => codexRows(t.id) })),
    ...t.subagents.map(s => ({ file: s.file, reader: () => codexRows(s.id), folded: true })),
  ];
}

/**
 * Turns a Codex log's rows into the transcript rows ChatLog reads: prompts, tool
 * calls and results, one assistant row per model call with its usage, and the turn's
 * start and end. request_user_input reads as AskUserQuestion: the chat asks the owner.
 */
export function codexRows(threadId: string): (row: any) => any[] {
  let model = '';
  let content: any[] = [];
  let since: string | undefined;
  // A model call's text and tool calls come before its usage record; the call is dated by its first.
  const reply = (at: string, call?: any): any[] => {
    if (!content.length && !call) {
      return [];
    }
    const message = {
      id: call?.response_id, model, usage: call && usageOf(call.usage), content,
      stop_reason: content.some(c => c.type === 'tool_use') ? 'tool_use' : undefined,
    };
    const timestamp = since ?? at;
    content = [];
    since = undefined;
    return [{ type: 'assistant', timestamp, message }];
  };
  return r => {
    const p = r?.payload ?? {};
    const at = r?.timestamp;
    const user = (c: any[]) => [...reply(at), { type: 'user', timestamp: at, message: { role: 'user', content: c } }];
    if (r?.type === 'turn_context') {
      model = String(p.model ?? model);
    } else if (r?.type === 'token_usage_record') {
      // A forked subagent's log replays its parent's history first.
      return p.thread_id === threadId ? reply(at, p) : [];
    } else if (r?.type === 'response_item') {
      if (p.type === 'message' && p.role === 'assistant') {
        since ??= at;
        content.push(...texts(p.content));
      } else if (p.type === 'function_call') {
        since ??= at;
        content.push({ type: 'tool_use', id: p.call_id, name: p.name === 'request_user_input' ? 'AskUserQuestion' : p.name, input: parse(p.arguments) });
      } else if (p.type === 'function_call_output') {
        const output = typeof p.output === 'string' ? p.output : texts(p.output);
        return user([{ type: 'tool_result', tool_use_id: p.call_id, content: output }]);
      }
    } else if (r?.type === 'event_msg') {
      if (p.type === 'task_started' || p.type === 'task_complete') {
        return [...reply(at), { type: 'turn', timestamp: at, open: p.type === 'task_started' }];
      }
      if (p.type === 'turn_aborted') {
        return user([{ type: 'text', text: INTERRUPTED }]);
      }
      if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        return user(texts(p.item.content));
      }
    }
    return [];
  };
}

/**
 * A Codex row as the transcript row the relay's hooks read a chat's tag from: the owner's
 * prompt or the chat's reply text, unbuffered, as each hook run reads only the new lines.
 */
export function codexTagRow(r: any): any {
  const p = r?.payload ?? {};
  if (r?.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
    return { type: 'user', message: { content: texts(p.item.content) } };
  }
  return r?.type === 'response_item' && p.type === 'message' && p.role === 'assistant' ? { type: 'assistant', message: { content: texts(p.content) } } : {};
}

/** The folder a Codex chat runs in, from its log's first line; a command's workdir does not change it. */
export function codexCwd(file: string): string | undefined {
  return metaOf(file)?.cwd || undefined;
}

/** Codex counts cached and written tokens inside input (B2a: 4,393 of 4,393 records). */
function usageOf(u: any) {
  const cached = u?.cached_input_tokens ?? 0;
  const write = u?.cache_write_input_tokens ?? 0;
  return {
    input_tokens: (u?.input_tokens ?? 0) - cached - write,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: write,
    output_tokens: u?.output_tokens ?? 0,
  };
}

function texts(content: unknown): { type: 'text'; text: string }[] {
  return (Array.isArray(content) ? content : [])
    .filter((c: any) => typeof c?.text === 'string')
    .map((c: any) => ({ type: 'text', text: c.text }));
}

function parse(text: unknown): any {
  try {
    return JSON.parse(String(text));
  } catch {
    return {};
  }
}

function logsIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(n => n.endsWith('.jsonl')).map(n => path.join(dir, n));
  } catch {
    return [];
  }
}

/** The log's session_meta, its first line; undefined while the line is unwritten. */
function metaOf(file: string): Meta | undefined {
  const p = parse(firstLine(file))?.payload;
  if (typeof p?.id !== 'string') {
    return undefined;
  }
  return { id: p.id, cwd: String(p.cwd ?? ''), vscode: p.originator === 'vscode_agent_host', parent: p.source?.subagent?.thread_spawn?.parent_thread_id };
}

/** The first line can be long: it carries the chat's tool list. */
function firstLine(file: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const chunks: Buffer[] = [];
    const buf = Buffer.alloc(1 << 16);
    for (let n; chunks.length < 256 && (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) {
      const end = buf.subarray(0, n).indexOf(10);
      chunks.push(Buffer.from(buf.subarray(0, end < 0 ? n : end)));
      if (end >= 0) {
        return Buffer.concat(chunks).toString('utf8');
      }
    }
  } catch {
    // Unreadable now: tried again on the next read.
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
  return '';
}
