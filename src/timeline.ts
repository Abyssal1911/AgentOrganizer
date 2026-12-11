import { MESSAGE_SEPARATOR } from './conductor/protocol';
import { editOf } from './edits';
import { JsonlTail } from './jsonl';
import { promptText } from './transcripts';

export type Sender = 'owner' | 'director' | 'developer' | 'auditor' | 'conductor';

export type Item =
  | { kind: 'text'; at: number; text: string }
  | { kind: 'tool'; at: number; name: string; detail: string }
  | { kind: 'edit'; at: number; file: string; added: number; removed: number; toolUseId: string; created: boolean };

/** One message an agent received and everything it did until its reply. */
export interface Turn {
  index: number;
  startedAt: number;
  endedAt: number;
  from: Sender;
  /** The message as delivered, without the session's opening instructions. */
  message: string;
  items: Item[];
  /** The text after the turn's last tool call: its report. */
  reply: string;
  model?: string;
  tools: number;
}

/** A session transcript read as turns, incrementally. */
export class SessionTimeline {
  readonly turns: Turn[] = [];
  private tail: JsonlTail;

  constructor(readonly file: string) {
    this.tail = new JsonlTail(file);
  }

  /** Returns true when the transcript changed. */
  update(): boolean {
    const read = this.tail.read();
    if (!read) {
      return false;
    }
    if (read.reset) {
      this.turns.length = 0;
    }
    read.rows.forEach(r => this.ingest(r));
    return true;
  }

  private ingest(r: any): void {
    if (r.isSidechain) {
      return;
    }
    const at = r.timestamp ? Date.parse(r.timestamp) : Date.now();
    if (r.type === 'user') {
      const prompt = promptText(r.message?.content);
      if (prompt) {
        const { from, message } = framing(prompt);
        this.turns.push({ index: this.turns.length, startedAt: at, endedAt: at, from, message, items: [], reply: '', tools: 0 });
        return;
      }
      const turn = this.current();
      const edit = turn && r.toolUseResult && typeof r.cwd === 'string' ? editOf(r.toolUseResult, r.cwd) : undefined;
      if (turn && edit) {
        const toolUseId = (r.message?.content ?? []).find((c: any) => c?.type === 'tool_result')?.tool_use_id ?? '';
        turn.items.push({ kind: 'edit', at, ...edit, toolUseId, created: r.toolUseResult.type === 'create' });
      }
      return;
    }
    const turn = this.current();
    if (r.type !== 'assistant' || !turn || r.message?.model === '<synthetic>') {
      return;
    }
    turn.endedAt = Math.max(turn.endedAt, at);
    turn.model = r.message?.model ?? turn.model;
    for (const c of r.message?.content ?? []) {
      if (c?.type === 'text' && c.text?.trim()) {
        turn.items.push({ kind: 'text', at, text: c.text.trim() });
      } else if (c?.type === 'tool_use') {
        turn.tools++;
        turn.items.push({ kind: 'tool', at, name: c.name, detail: describeTool(c.input) });
      }
    }
    turn.reply = replyOf(turn.items);
  }

  private current(): Turn | undefined {
    return this.turns[this.turns.length - 1];
  }
}

/** The texts written after the last tool call. */
function replyOf(items: Item[]): string {
  const lastTool = items.map(i => i.kind).lastIndexOf('tool');
  return items.slice(lastTool + 1).filter(i => i.kind === 'text').map(i => (i as { text: string }).text).join('\n\n');
}

/**
 * Who sent a prompt, from the conductor's framing ("The director writes ..."),
 * and the message without a new session's opening instructions.
 */
export function framing(prompt: string): { from: Sender; message: string } {
  const split = prompt.indexOf(MESSAGE_SEPARATOR);
  const body = split >= 0 ? prompt.slice(split + MESSAGE_SEPARATOR.length) : prompt;
  const sender = /^The (owner|director|developer|auditor) writes(?: \(saved as [^)]*\))?:\n\n/.exec(body);
  if (sender) {
    return { from: sender[1] as Sender, message: body.slice(sender[0].length) };
  }
  if (/^Your session has reached/.test(body)) {
    return { from: 'conductor', message: body };
  }
  return { from: 'owner', message: body };
}

/** A tool call in a few words: the command, file or pattern it works on. */
export function describeTool(input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const detail = String(i.command ?? i.file_path ?? i.notebook_path ?? i.pattern ?? i.url ?? i.description ?? i.query ?? '');
  const line = detail.split('\n')[0];
  return line.length > 90 ? line.slice(0, 87) + '...' : line;
}
