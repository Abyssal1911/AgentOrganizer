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
  const archived = card('gone', { archived: true, vscodeLink: 'agent-host-session://ahp-session/abc' });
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

test("a Codex relay chat's card says what the organizer cannot enforce there", () => {
  const texts = (box: FakeElement) => box.text;
  assert.match(texts(view().run('card(c, "")', { c: card('cx', { codex: true }) })),
    /Codex chat: chats it creates get full access whatever its own setting; a chat it opens in a new folder waits until you press Trust; the organizer cannot keep its turn open while a background command runs\./);
  assert.doesNotMatch(texts(view().run('card(c, "")', { c: card('cl') })), /Codex chat/);
  assert.doesNotMatch(texts(view().run('card(c, "")', { c: card('own', { codex: true, inRelay: false }) })), /Codex chat/, "the owner's own Codex chats are left alone");
});

/** A phase's relay section with these alerts, one step and a running clock. */
const phase = (alerts: object[]) => ({ name: 'Z2', costUsd: 1, relay: { charter: { status: 'approved', rounds: 3, file: 'c' }, steps: [{ title: 'Z2 developer: Z2a', sent: 2 }],
  lines: [], caps: { stepsPerRun: 3, stepHours: 3 }, clock: { step: 'Z2a', activeMs: 600000, capMs: 10800000 }, alerts } });
const open = (d: FakeElement) => (d as unknown as { open: boolean }).open;
const summary = (d: FakeElement) => (d.children[0] as FakeElement).text;
/** Opens or closes a section as the owner's click would. */
const toggle = (d: FakeElement) => { (d as unknown as { open: boolean }).open = !open(d); d.dispatch('toggle'); };

test("a phase's red alerts sit in one open section, its yellow ones in one closed section, each with its count", () => {
  const stop = { level: 'stop', text: 'Z2 director waits for your answer.', resumable: true };
  const warns = [{ level: 'warn', text: 'A is past the size limit.' }, { level: 'warn', text: 'B got 2 chat message(s).' }];
  const box: FakeElement = view().run('relaySection(p)', { p: phase([stop, ...warns]) });
  const [red, yellow, ...more] = box.all('alerts');
  assert.equal(more.length, 0);
  assert.deepEqual([red.tag, summary(red), open(red)], ['details', 'Needs you (1)', true]);
  assert.deepEqual([yellow.tag, summary(yellow), open(yellow)], ['details', 'Warnings (2)', false]);
  assert.deepEqual(red.all('relay-alert').map(a => a.text), [`${stop.text} Resume relay`]);
  assert.deepEqual(yellow.all('relay-alert').map(a => a.text), warns.map(w => w.text));
  const stopOnly: FakeElement = view().run('relaySection(p)', { p: phase([stop]) });
  assert.deepEqual(stopOnly.all('alerts').map(summary), ['Needs you (1)']);
});

test("the phase head's chips fold into one closed section; the charter chip and Open charter stay outside it", () => {
  const box: FakeElement = view().run('relaySection(p)', { p: phase([]) });
  const head = box.all('relay-head')[0];
  const [chips, ...more] = box.all('head-chips');
  assert.equal(more.length, 0);
  assert.deepEqual([chips.tag, summary(chips), open(chips)], ['details', 'Steps and limits', false]);
  assert.deepEqual(chips.all('chip').map(c => c.text), ['Z2 developer: Z2a: 2 sent', '$1.00, no cost cap', 'Z2a: 0h 10m of 3h', '3 steps per run']);
  assert.deepEqual(head.children.map(c => (c as FakeElement).text), ['charter approved', 'Open charter', chips.text]);
});

test('a section the owner opened or closed stays so across redraws, whichever way it starts', () => {
  const { run } = view();
  const draw = (): FakeElement => run('relaySection(p)', { p: phase([{ level: 'stop', text: 'Stop.' }, { level: 'warn', text: 'Warn.' }]) });
  const first = draw();
  const [red, yellow] = first.all('alerts');
  toggle(red);
  toggle(yellow);
  toggle(first.all('head-chips')[0]);
  const again = draw();
  assert.deepEqual(again.all('alerts').map(open), [false, true]);
  assert.equal(open(again.all('head-chips')[0]), true);
});

test("the top bar's alerts fold the same way: the red open, the yellow closed", () => {
  const top = (hooks: string, refused?: string): FakeElement[] => {
    const { run } = view();
    run('state.projects = []; state.hooks = h; state.merge = m', { h: { state: hooks, text: `Hooks ${hooks}.` }, m: refused ? { refused } : undefined });
    return run('header(b)', { b: { phases: [], unsorted: [], costUsd: 0 } }).all('alerts');
  };
  assert.deepEqual(top('stale', 'No merge proposal.').map(d => [d.tag, summary(d), open(d)]), [['details', 'Warnings (2)', false]]);
  assert.deepEqual(top('missing').map(d => [d.tag, summary(d), open(d)]), [['details', 'Needs you (1)', true]]);
});

test('the Running list is one open section with its count', () => {
  const run = { taskId: 't', command: 'npm test', label: 'Full suite', startedAt: now - 60000, minutes: 10, source: 'named' };
  const board = { phases: [], unsorted: [card('a', { runs: [run, { ...run, taskId: 'u' }] as ChatCard['runs'] })] };
  const running: FakeElement = view().run('runningList(b)', { b: board });
  assert.deepEqual([running.tag, summary(running), open(running), running.all('running-row').length], ['details', 'Running (2)', true, 2]);
});
