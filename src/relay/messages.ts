import { parseHeader, RelayHeader } from '../classify';

/** One message a chat sent to another with the agent host's chat tools. */
export interface RelayMessage {
  /** The sender's transcript id and the tool call's id: stable across reads. */
  key: string;
  at: number;
  /** create: the first prompt of a chat the sender created. */
  kind: 'send' | 'create';
  /** The receiving chat's id, as in agent-host-session://ahp-session/<id>; for a created chat, known from the result. */
  toChatId?: string;
  text: string;
  header?: RelayHeader;
  /** The host's id for the message, which a later replace or cancel names. */
  messageId?: string;
  cancelled: boolean;
  /** Sent while the sender waited for the owner: a holding line that needs no reply. */
  whileWaiting: boolean;
  /** Lines the sender changed in the project since its previous message. */
  changes: { added: number; removed: number; files: number };
}

/** A relay tool call as found in an assistant line. */
export interface RelayCall {
  operation: 'send' | 'replace' | 'cancel' | 'create';
  toChatId?: string;
  text: string;
  messageId?: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** A chat link; a sub-chat's names its session, then the chat in ?chat=. */
const CHAT_ID = new RegExp(String.raw`agent-host-session://ahp-session/(${UUID})(?:\?(?:[^#\s]*&)?chat=(${UUID}))?`, 'i');

/** send_message or create_session, whatever server prefix the host gives the tools. */
export function relayCall(toolUse: any): RelayCall | undefined {
  const name = String(toolUse?.name ?? '');
  const input = toolUse?.input ?? {};
  if (/(^|__)send_message$/.test(name)) {
    const operation = input.operation === 'replace' || input.operation === 'cancel' ? input.operation : 'send';
    return { operation, toChatId: chatIdOf(input.session), text: String(input.message ?? ''), messageId: input.messageId };
  }
  if (/(^|__)create_session$/.test(name)) {
    return { operation: 'create', text: String(input.prompt ?? '') };
  }
  return undefined;
}

export function chatIdOf(link: unknown): string | undefined {
  const m = CHAT_ID.exec(String(link ?? ''));
  return (m?.[2] ?? m?.[1])?.toLowerCase();
}

export function newMessage(key: string, at: number, call: RelayCall, changes: RelayMessage['changes']): RelayMessage {
  return {
    key, at, kind: call.operation === 'create' ? 'create' : 'send', toChatId: call.toChatId,
    text: call.text, header: parseHeader(call.text), cancelled: false, whileWaiting: false, changes,
  };
}

/** Fills in what a tool result tells: the created chat's id, or the host's message id. */
export function applyResult(m: RelayMessage, resultText: string): void {
  if (m.kind === 'create') {
    m.toChatId ??= chatIdOf(resultText);
    return;
  }
  try {
    const r = JSON.parse(resultText);
    m.messageId = r.messageId ?? m.messageId;
    m.cancelled = r.action === 'cancelled';
  } catch {
    // Not the host's JSON: keep what the call said.
  }
}

/** "[Z2 director → owner]" as the first line: the director's question for the owner. */
export function asksOwner(text: string): boolean {
  return parseHeader(text)?.to === 'owner';
}

/**
 * A chat's relay traffic, fed row by row by its transcript reader: the
 * messages it sent, and whether it waits for the owner.
 */
export class RelayLog {
  readonly messages: RelayMessage[] = [];
  /** The chat asked the owner (a "→ owner" header) and the owner has not answered yet. */
  waitingForOwner = false;
  /** Relay messages that arrived while the chat waited for the owner. */
  wokenWhileWaiting = 0;
  /** Relay calls whose result has not been read yet, by tool call id. */
  private pending = new Map<string, { call: RelayCall; message?: RelayMessage }>();
  private since = { added: 0, removed: 0, files: new Set<string>() };

  constructor(private readonly chatId: string) {}

  assistant(content: unknown, at: number): void {
    for (const c of Array.isArray(content) ? content : []) {
      if (c?.type === 'text' && asksOwner(String(c.text ?? ''))) {
        this.waitingForOwner = true;
      }
      const call = c?.type === 'tool_use' ? relayCall(c) : undefined;
      if (!call || this.pending.has(c.id)) {
        continue;
      }
      if (call.operation === 'replace' || call.operation === 'cancel') {
        this.pending.set(c.id, { call });
        continue;
      }
      const { added, removed, files } = this.since;
      const message = newMessage(`${this.chatId}:${c.id}`, at, call, { added, removed, files: files.size });
      message.whileWaiting = this.waitingForOwner;
      this.since = { added: 0, removed: 0, files: new Set() };
      this.messages.push(message);
      this.pending.set(c.id, { call, message });
    }
  }

  /** A user line: tool results, a prompt (the owner's or another chat's), and the edit it recorded, if any. */
  user(content: unknown, prompt: string, edit?: { file: string; added: number; removed: number }): void {
    for (const c of Array.isArray(content) ? content : []) {
      const p = c?.type === 'tool_result' ? this.pending.get(c.tool_use_id) : undefined;
      if (p) {
        this.pending.delete(c.tool_use_id);
        this.result(p.call, p.message, !!c.is_error, resultText(c.content));
      }
    }
    if (prompt) {
      if (!parseHeader(prompt)) {
        this.waitingForOwner = false;
      } else if (this.waitingForOwner) {
        this.wokenWhileWaiting++;
      }
    }
    if (edit) {
      this.since.added += edit.added;
      this.since.removed += edit.removed;
      this.since.files.add(edit.file.toLowerCase());
    }
  }

  private result(call: RelayCall, message: RelayMessage | undefined, failed: boolean, text: string): void {
    if (message) {
      if (failed) {
        this.messages.splice(this.messages.indexOf(message), 1);
      } else {
        applyResult(message, text);
      }
      return;
    }
    const target = this.messages.find(m => m.messageId && m.messageId === call.messageId);
    if (!target || failed) {
      return;
    }
    if (call.operation === 'cancel') {
      target.cancelled = true;
    } else {
      target.text = call.text;
      target.header = parseHeader(call.text);
    }
  }
}

/** The text of a tool result's content. */
export function resultText(content: unknown): string {
  return typeof content === 'string'
    ? content
    : Array.isArray(content) ? content.map((c: any) => String(c?.text ?? '')).join('\n') : '';
}
