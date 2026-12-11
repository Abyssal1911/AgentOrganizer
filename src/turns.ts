import { parseHeader } from './classify';

/** Stop reasons that end a turn; "tool_use" means the turn goes on. */
const TURN_ENDS = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal']);
const INTERRUPTED = /^\[Request interrupted/;

/** A tag on the first line of a reply's text, such as "[Z2 director]", or ''. */
export function checkInLine(content: unknown): string {
  for (const c of Array.isArray(content) ? content : []) {
    if (c?.type === 'text') {
      const line = String(c.text ?? '').trimStart().split('\n')[0].trim();
      if (parseHeader(line)) {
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
  private askId?: string;

  user(content: unknown, prompt: string): void {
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
  }

  assistant(message: any): void {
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
  }
}
