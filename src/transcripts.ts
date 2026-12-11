import * as fs from 'fs';
import { costOf, Usage, zeroUsage } from './pricing';

export interface ChatStats {
  id: string;
  file: string;
  firstPrompt: string;
  firstAt?: number;
  lastAt?: number;
  model?: string;
  calls: number;
  /** Tokens the model read on the latest call: the chat's current size. */
  contextNow: number;
  contextPeak: number;
  totals: Usage;
  costUsd: number;
  lastReply: string;
}

interface Call {
  model: string;
  usage: Usage;
}

/**
 * One chat transcript, read incrementally: each update() reads only the bytes
 * appended since the last one.
 */
export class ChatLog {
  private offset = 0;
  private partial = '';
  private calls = new Map<string, Call>();
  private lastCallId?: string;
  private replyCallId?: string;
  private replyParts: string[] = [];
  readonly stats: ChatStats;

  constructor(readonly file: string, id: string) {
    this.stats = {
      id, file, firstPrompt: '', calls: 0, contextNow: 0, contextPeak: 0,
      totals: zeroUsage(), costUsd: 0, lastReply: '',
    };
  }

  /** Returns true when the transcript changed. */
  update(): boolean {
    let size: number;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return false;
    }
    if (size < this.offset) {
      this.reset();
    }
    if (size === this.offset) {
      return false;
    }
    const fd = fs.openSync(this.file, 'r');
    try {
      const buf = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      this.offset = size;
      this.ingest(buf.toString('utf8'));
    } finally {
      fs.closeSync(fd);
    }
    return true;
  }

  /** Feeds raw transcript text; a trailing incomplete line waits for more. */
  ingest(text: string): void {
    const lines = (this.partial + text).split('\n');
    this.partial = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) {
        this.ingestLine(line);
      }
    }
    this.summarize();
  }

  private ingestLine(line: string): void {
    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      return;
    }
    if (r.isSidechain) {
      return;
    }
    const at = r.timestamp ? Date.parse(r.timestamp) : NaN;
    if (!Number.isNaN(at)) {
      this.stats.firstAt ??= at;
      this.stats.lastAt = Math.max(this.stats.lastAt ?? at, at);
    }
    if (r.type === 'user') {
      const prompt = promptText(r.message?.content);
      if (prompt && !this.stats.firstPrompt) {
        this.stats.firstPrompt = prompt;
      }
    } else if (r.type === 'assistant') {
      this.ingestAssistant(r.message);
    }
  }

  private ingestAssistant(m: any): void {
    if (!m?.id || !m.usage || m.model === '<synthetic>') {
      return;
    }
    const u = m.usage;
    // Lines of one call repeat its usage; the last line has the final output count.
    this.calls.set(m.id, {
      model: m.model,
      usage: {
        input: u.input_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
        output: u.output_tokens ?? 0,
      },
    });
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
    this.offset = 0;
    this.partial = '';
    this.calls.clear();
    this.lastCallId = this.replyCallId = undefined;
    this.replyParts = [];
    Object.assign(this.stats, { firstPrompt: '', firstAt: undefined, lastAt: undefined, model: undefined });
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
      peak = Math.max(peak, contextOf(c.usage));
    }
    s.calls = this.calls.size;
    s.totals = totals;
    s.costUsd = cost;
    s.contextPeak = peak;
    const last = this.lastCallId ? this.calls.get(this.lastCallId) : undefined;
    s.contextNow = last ? contextOf(last.usage) : 0;
    s.lastReply = this.replyParts.join('\n\n');
  }
}

function contextOf(u: Usage): number {
  return u.input + u.cacheRead + u.cacheWrite;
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
