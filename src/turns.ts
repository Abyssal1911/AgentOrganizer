import { parseHeader } from './classify';

/** Stop reasons that end a turn; "tool_use" means the turn goes on. */
const TURN_ENDS = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal']);
const INTERRUPTED = /^\[Request interrupted/;

/** A tag naming a phase on the first line of a reply's text, such as "[Z2 director]", or ''; the hooks too skip "[director]". */
export function checkInLine(content: unknown): string {
  for (const c of Array.isArray(content) ? content : []) {
    if (c?.type === 'text') {
      const line = String(c.text ?? '').trimStart().split('\n')[0].trim();
      if (parseHeader(line)?.phase) {
        return line;
      }
    }
  }
  return '';
}

/**
 * Where a chat stands, fed row by row by its transcript reader: mid-turn or
 * not, waiting in a question for the owner, and its check-in line.
 */
export class TurnState {
  /** The chat is mid-turn: a model call or a tool is running (or a tool waits for approval). */
  turnOpen = false;
  /** An AskUserQuestion call has no answer yet. */
  askingOwner = false;
  /**
   * The first tag at the start of the chat's own words, such as "[Z2 director]":
   * a chat started without a tag enters its phase with it.
   */
  checkIn = '';
  /** The chat's turns, oldest first; the open turn has no end yet. */
  readonly busy: { from: number; to?: number }[] = [];
  private askId?: string;

  user(content: unknown, prompt: string, at = NaN): void {
    for (const c of Array.isArray(content) ? content : []) {
      if (c?.type === 'tool_result') {
        this.turnOpen = true;
        if (c.tool_use_id === this.askId) {
          this.askingOwner = false;
        }
      }
    }
    if (prompt) {
      this.turnOpen = !INTERRUPTED.test(prompt);
      this.askingOwner = false;
    }
    this.mark(at);
  }

  assistant(message: any, at = NaN): void {
    for (const c of Array.isArray(message?.content) ? message.content : []) {
      if (c?.type === 'tool_use' && c.name === 'AskUserQuestion') {
        this.askingOwner = true;
        this.askId = c.id;
      }
    }
    this.checkIn ||= checkInLine(message?.content);
    const reason = message?.stop_reason;
    if (reason === 'tool_use') {
      this.turnOpen = true;
    } else if (TURN_ENDS.has(reason)) {
      this.turnOpen = false;
    }
    this.mark(at);
  }

  /** A log that marks its turns itself (Codex's task_started and task_complete). */
  set(open: boolean, at = NaN): void {
    this.turnOpen = open;
    this.mark(at);
  }

  /** Opens or closes a busy interval when the turn opened or closed at this row. */
  private mark(at: number): void {
    const last = this.busy.at(-1);
    const open = !!last && last.to === undefined;
    if (Number.isNaN(at) || open === this.turnOpen) {
      return;
    }
    if (this.turnOpen) {
      this.busy.push({ from: at });
    } else {
      last!.to = at;
    }
  }
}
