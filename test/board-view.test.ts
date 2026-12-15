import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatCard } from '../src/board';
import { card as baseCard, FakeElement, loadBoardView } from './helpers';

const now = Date.now();
const LIMITS = { director: 150000, developer: 250000, auditor: 250000 };
const changes = { added: 12, removed: 3, files: 1, byFile: [{ file: 'src/x.ts', added: 12, removed: 3 }] };

const card = (id: string, extra: Partial<ChatCard> = {}) =>
  baseCard(id, { lastAt: now - 60000, lastCallAt: now - 60000, costUsd: 2.5, changes, task: { line: 'Build it', full: 'Build it' }, ...extra });

/** The Board view with the saved view given, and a board of these unsorted chats. */
function view(expanded: string[] = []) {
  const board = loadBoardView();
  board.run('state = s', { s: { limits: LIMITS, warnTokens: 100000, noReplyMs: 600000, view: { folded: [], hidden: {}, pinned: [], expanded } } });
  return board;
}

const buttons = (box: FakeElement) => box.children.flatMap(function walk(n): string[] {
  return typeof n === 'string' ? [] : [...(n.tag === 'button' ? [n.text] : []), ...n.children.flatMap(walk)];
});

test('an archived chat is in no status row and not in the Running list', () => {
  const run = { taskId: 't', command: 'npm test', label: 'Full suite', startedAt: now - 60000, minutes: 10, source: 'named' };
  const board = { phases: [], unsorted: [
    card('live', { waitingForOwner: true, runs: [run] as ChatCard['runs'] }),
    card('gone', { archived: true, waitingForOwner: true, runs: [run] as ChatCard['runs'] }),
  ] };
  const { run: js } = view();
  const strip: FakeElement = js('statusStrip(b)', { b: board });
  assert.match(strip.text, /Waiting for you \(1\)live/);
  assert.doesNotMatch(strip.text, /gone/);
  const running: FakeElement = js('runningList(b)', { b: board });
  assert.equal(running.all('running-row').length, 1);
  assert.doesNotMatch(running.text, /gone/);
});

test("an archived chat's card shrinks to its name, lines, Open chat and cost; its arrow expands it, as the owner left it", () => {
  const archived = card('gone', { archived: true, vscodeChatId: 'abc' });
  const { run, posted } = view();
  const small: FakeElement = run('card(c, "#2")', { c: archived });
  const [name, rest] = small.children as FakeElement[];
  assert.equal(small.children.length, 2, 'the name on its own line, the rest on a second');
  assert.equal(name.className, 'title');
  assert.deepEqual([name.textContent, ...buttons(name), name.children.length], ['#2 gone', '▸', 1], 'nothing but the arrow and the name shares its line');
  assert.equal(rest.text, '+12 −3 · 1 file+12 −3src/x.tsEdits by this chat\'s edit tools in project files; shell-made changes are not counted.Open chat≈ $2.50');
  assert.deepEqual(buttons(small), ['▸', 'Open chat']);
  assert.equal(small.all('bar').length + small.all('task').length, 0);
  small.all('fold')[0].click();
  assert.deepEqual({ ...(posted.at(-1) as object) }, { type: 'expand', id: 'gone', expanded: true });

  const full: FakeElement = view(['gone']).run('card(c, "#2")', { c: archived });
  assert.deepEqual(buttons(full), ['▾', 'Copy last reply', 'Open chat', 'Edit']);
  assert.equal(full.all('bar').length, 1);
  assert.match(full.text, /Build it/);
  const openIn = (box: FakeElement) => box.all('actions').flatMap(a => a.children)
    .filter((n): n is FakeElement => typeof n !== 'string' && n.text === 'Open chat').map(b => `${b.tag}.${b.className}`);
  assert.deepEqual(openIn(small), openIn(full), "the shrunk card's Open chat is the full card's button, in its actions row");
  assert.equal(openIn(full).length, 1);

  const live: FakeElement = view().run('card(c, "")', { c: card('live') });
  assert.deepEqual(buttons(live), ['Copy last reply', 'Show reply', 'Edit'], 'a live card has no arrow');
  const noChat: FakeElement = view().run('card(c, "")', { c: card('old', { archived: true }) });
  assert.deepEqual(buttons(noChat), ['▸', 'Show reply'], 'the label follows the full card');
});
