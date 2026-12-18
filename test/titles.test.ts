import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildBoard, openAction } from '../src/board';
import { chatIdOf } from '../src/relay/messages';
import { VsCodeTitles } from '../src/titles';
import { card, chat } from './helpers';

const PARENT = 'aaaaaaaa-0000-4000-8000-000000000000';
const SUB = 'bbbbbbbb-0000-4000-8000-000000000000';
const OPEN = 'agent-host-session://ahp-session/';

/** One chat folder of VS Code's store, as measured in B2c: a session_metadata table of keys and values. */
function folder(store: string, name: string, meta: Record<string, string>): void {
  fs.mkdirSync(path.join(store, name));
  const db = new DatabaseSync(path.join(store, name, 'session.db'));
  db.exec('create table session_metadata (key text, value text, turn_id text)');
  for (const [key, value] of Object.entries(meta)) {
    db.prepare('insert into session_metadata (key, value) values (?, ?)').run(key, value);
  }
  db.close();
}

test("a sub-chat is found through its parent's peerChats: its id, its parent, its title and archived flag", () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-titles-'));
  try {
    const b64 = Buffer.from(`claude:/${PARENT}`).toString('base64url');
    const uri = `ahp-chat://${SUB}/${b64}`;
    folder(store, PARENT, {
      customTitle: 'Z2 director',
      defaultChatProviderData: JSON.stringify({ sdkSessionId: 'main-t' }),
      peerChats: JSON.stringify([{ uri, archived: true, providerData: JSON.stringify({ sdkSessionId: 'sub-t' }) }]),
      [`customChatTitle:${uri}`]: 'Probe sub-chat',
      [`customChatTitleSource:${uri}`]: 'agent',
    });
    // The sub-chat's own folder keeps its transcript id under another key; the parent's list is the one read.
    folder(store, `${SUB}-${b64}`, { customTitle: 'Probe sub-chat', 'agentHost.chatProviderData': JSON.stringify({ sdkSessionId: 'sub-t' }) });
    const titles = new VsCodeTitles(store).read();
    assert.deepEqual(titles.get('main-t'), { title: 'Z2 director', titleSource: undefined, archived: false, chatId: PARENT });
    assert.deepEqual(titles.get('sub-t'), { title: 'Probe sub-chat', titleSource: 'agent', archived: true, chatId: SUB, parentId: PARENT });
    assert.equal(titles.size, 2);
  } finally {
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("a sub-chat's card opens it by its parent's link with ?chat=; a main chat's by its own", () => {
  const board = buildBoard([chat('sub-t', 'Probe'), chat('main-t', 'Main')], new Map([
    ['sub-t', { archived: false, chatId: SUB, parentId: PARENT }],
    ['main-t', { archived: false, chatId: PARENT }],
  ]), {});
  const byId = new Map(board.unsorted.map(c => [c.id, c]));
  assert.equal(byId.get('sub-t')?.vscodeLink, `${OPEN}${PARENT}?chat=${SUB}`);
  assert.equal(byId.get('sub-t')?.vscodeChatId, SUB);
  assert.equal(byId.get('main-t')?.vscodeLink, `${OPEN}${PARENT}`);
});

test('a card opens its chat, else shows its last reply, else says it has neither', () => {
  assert.deepEqual(openAction(card('a', { vscodeLink: `${OPEN}${PARENT}` }), 'hi'), { link: `${OPEN}${PARENT}` });
  assert.deepEqual(openAction(card('a'), 'hi'), { reply: 'hi' });
  assert.deepEqual(openAction(card('a'), undefined), { none: true });
});

test("a link to a sub-chat names the sub-chat, not its parent", () => {
  assert.equal(chatIdOf(`${OPEN}${PARENT}?chat=${SUB}`), SUB);
  assert.equal(chatIdOf(`${OPEN}${PARENT}`), PARENT);
});

test('a malformed peerChats drops only the bad peers; the parent keeps its title and link', () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-titles-'));
  try {
    const uri = `ahp-chat://${SUB}/${Buffer.from(`claude:/${PARENT}`).toString('base64url')}`;
    const good = { uri, providerData: JSON.stringify({ sdkSessionId: 'sub-t' }) };
    const cases = { '{': 'bad-json', '{"a":1}': 'not-array', [JSON.stringify([null, { uri, providerData: '{' }, good])]: 'bad-entry' };
    Object.entries(cases).forEach(([peerChats, id], i) => folder(store, `${i}aaaaaaa-0000-4000-8000-000000000000`, {
      customTitle: id, defaultChatProviderData: JSON.stringify({ sdkSessionId: id }), peerChats,
    }));
    const titles = new VsCodeTitles(store).read();
    for (const [i, id] of Object.values(cases).entries()) {
      assert.deepEqual(titles.get(id), { title: id, titleSource: undefined, archived: false, chatId: `${i}aaaaaaa-0000-4000-8000-000000000000` });
    }
    assert.equal(titles.get('sub-t')?.chatId, SUB);
    assert.equal(titles.size, 4);
  } finally {
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("a Codex chat is found by codex.threadId; a Codex sub-chat through its parent's peerChats and its own folder (B2e1)", () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-titles-'));
  try {
    // As measured: the peer entry names the sub-chat's own folder, whose record holds the log's thread id.
    const subFolder = '01a26f03-1692-7322-9a87-191a372792a6';
    const uri = `ahp-chat://${SUB}/${Buffer.from(`codex:/${PARENT}`).toString('base64url')}`;
    folder(store, PARENT, {
      'codex.threadId': 'main-thread',
      customTitle: 'B9 director',
      customTitleSource: 'auto',
      isArchived: 'true',
      defaultChatProviderData: JSON.stringify({ sessionId: PARENT, model: { id: '@provider=vscode-proxy:gpt-6.3-astra' } }),
      peerChats: JSON.stringify([{ uri, isRead: true, providerData: JSON.stringify({ sessionId: subFolder }) }]),
      [`customChatTitle:${uri}`]: 'Codex sub-chat',
      [`customChatTitleSource:${uri}`]: 'agent',
    });
    folder(store, subFolder, { 'codex.threadId': 'sub-thread', peerChatBacking: uri });
    const titles = new VsCodeTitles(store).read();
    assert.deepEqual(titles.get('main-thread'), { title: 'B9 director', titleSource: 'auto', archived: true, chatId: PARENT });
    assert.deepEqual(titles.get('sub-thread'), { title: 'Codex sub-chat', titleSource: 'agent', archived: false, chatId: SUB, parentId: PARENT });
    const board = buildBoard([chat('sub-thread', 'Probe')], titles, {});
    assert.equal(board.unsorted[0].vscodeLink, `${OPEN}${PARENT}?chat=${SUB}`);
  } finally {
    fs.rmSync(store, { recursive: true, force: true });
  }
});
