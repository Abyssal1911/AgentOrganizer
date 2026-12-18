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
  /** A sub-chat's session; it opens by agent-host-session://ahp-session/<parentId>?chat=<chatId>. */
  parentId?: string;
}

interface Cached {
  stamp: number;
  sessionId?: string;
  chat: VsCodeChat;
  /** The session's sub-chats, by transcript id; a Codex sub-chat's by its own folder. */
  peers: Map<string, VsCodeChat>;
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
    const entries: [string, Cached][] = [];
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
          entry.peers.forEach(peer => (peer.parentId = name));
        }
        this.cache.set(name, entry);
      }
      entries.push([name, entry]);
    }
    // A Codex sub-chat's folder holds its log's id (B2e1).
    const logOf = new Map(entries.map(([name, e]) => [name, e.sessionId]));
    for (const [, entry] of entries) {
      entry.peers.forEach((peer, key) => peer.parentId && out.set(logOf.get(key) ?? key, peer));
    }
    for (const [, entry] of entries) {
      // A chat can have a second, provider-keyed folder; keep the one VS Code opens.
      if (entry.sessionId && !out.get(entry.sessionId)?.chatId) {
        out.set(entry.sessionId, entry.chat);
      }
    }
    return out;
  }
}

function readOne(Db: typeof DatabaseSync, file: string): Omit<Cached, 'stamp'> {
  let db: DatabaseSync | undefined;
  try {
    db = new Db(file, { readOnly: true });
    const rows = db.prepare(
      `select key, value from session_metadata where turn_id is null
       and (key in ('customTitle', 'customTitleSource', 'defaultChatProviderData', 'isArchived', 'peerChats', 'codex.threadId')
       or key like 'customChatTitle%')`,
    ).all() as { key: string; value: string }[];
    const kv = new Map(rows.map(r => [r.key, r.value]));
    const provider = JSON.parse(kv.get('defaultChatProviderData') ?? '{}');
    return {
      sessionId: provider.sdkSessionId ?? kv.get('codex.threadId'),
      chat: { title: kv.get('customTitle') || undefined, titleSource: kv.get('customTitleSource'), archived: kv.get('isArchived') === 'true' },
      peers: peerChats(kv),
    };
  } catch {
    return { chat: { archived: false }, peers: new Map() };
  } finally {
    db?.close();
  }
}

/**
 * A session's sub-chats, listed in its peerChats (measured in B2c): the
 * sub-chat's own folder keeps no title source or archived flag of its own.
 */
function peerChats(kv: Map<string, string>): Map<string, VsCodeChat> {
  const out = new Map<string, VsCodeChat>();
  const peers = tryParse(kv.get('peerChats') ?? '[]');
  for (const peer of Array.isArray(peers) ? peers : []) {
    // A malformed entry drops only itself, never the parent's record.
    const chatId = /^ahp-chat:\/\/([^/]+)\//.exec(String(peer?.uri))?.[1];
    const data = tryParse(peer?.providerData ?? '{}');
    const sessionId = data?.sdkSessionId ?? data?.sessionId;
    if (chatId && UUID.test(chatId) && sessionId) {
      const title = kv.get(`customChatTitle:${peer.uri}`) || undefined;
      out.set(sessionId, { title, titleSource: kv.get(`customChatTitleSource:${peer.uri}`), archived: peer.archived === true, chatId });
    }
  }
  return out;
}

function tryParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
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
