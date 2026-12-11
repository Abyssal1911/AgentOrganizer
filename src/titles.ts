import * as fs from 'fs';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';

export interface VsCodeChat {
  title?: string;
  /** Who set the title: "auto" (VS Code), "agent" (a chat tool); anything else is taken as the owner's rename (untested guess). */
  titleSource?: string;
  archived: boolean;
  /** The id VS Code opens the chat by: agent-host-session://ahp-session/<chatId>. */
  chatId?: string;
}

interface Cached {
  stamp: number;
  sessionId?: string;
  chat: VsCodeChat;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Chat titles from VS Code's agent session store: one SQLite database per
 * chat, re-read only when its files change.
 */
export class VsCodeTitles {
  private cache = new Map<string, Cached>();

  constructor(private readonly dir: string) {}

  /** Transcript id to title, for every chat VS Code knows about. */
  read(): Map<string, VsCodeChat> {
    const out = new Map<string, VsCodeChat>();
    const sqlite = loadSqlite();
    if (!sqlite) {
      return out;
    }
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return out;
    }
    for (const name of names) {
      const db = path.join(this.dir, name, 'session.db');
      const stamp = Math.max(mtime(db), mtime(db + '-wal'));
      if (stamp < 0) {
        continue;
      }
      let entry = this.cache.get(name);
      if (!entry || entry.stamp !== stamp) {
        entry = { stamp, ...readOne(sqlite.DatabaseSync, db) };
        if (UUID.test(name)) {
          entry.chat.chatId = name;
        }
        this.cache.set(name, entry);
      }
      // A chat can have a second, provider-keyed folder; keep the one VS Code opens.
      if (entry.sessionId && !out.get(entry.sessionId)?.chatId) {
        out.set(entry.sessionId, entry.chat);
      }
    }
    return out;
  }
}

function readOne(Db: typeof DatabaseSync, file: string): { sessionId?: string; chat: VsCodeChat } {
  let db: DatabaseSync | undefined;
  try {
    db = new Db(file, { readOnly: true });
    const rows = db.prepare(
      `select key, value from session_metadata where turn_id is null
       and key in ('customTitle', 'customTitleSource', 'defaultChatProviderData', 'isArchived')`,
    ).all() as { key: string; value: string }[];
    const kv = new Map(rows.map(r => [r.key, r.value]));
    const provider = JSON.parse(kv.get('defaultChatProviderData') ?? '{}');
    return {
      sessionId: provider.sdkSessionId,
      chat: { title: kv.get('customTitle') || undefined, titleSource: kv.get('customTitleSource'), archived: kv.get('isArchived') === 'true' },
    };
  } catch {
    return { chat: { archived: false } };
  } finally {
    db?.close();
  }
}

function mtime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return -1;
  }
}

function loadSqlite(): typeof import('node:sqlite') | undefined {
  try {
    return require('node:sqlite');
  } catch {
    return undefined;
  }
}
