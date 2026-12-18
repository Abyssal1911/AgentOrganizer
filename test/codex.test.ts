import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { CodexIndex, codexRows } from '../src/codex';
import { costOf, Usage } from '../src/pricing';
import { relayEntries } from '../src/relay/view';
import { ProjectStore } from '../src/store';
import { ChatLog } from '../src/transcripts';

/** Trimmed from the B2a probe chat's real logs; built by e1_fixture.py in the B2 scratch folder. */
const FIXTURE = path.join(__dirname, '..', '..', 'test', 'fixtures', 'codex');
const DAY = path.join(FIXTURE, 'sessions', '2026', '12', '18');
const PROJECT = 'c:\\work\\relay\\';
const PARENT = '01a28a56-cf68-7361-a5b2-63b9ab534f16';
const CHILD = '01a28a57-69c0-7740-8161-fb8392017927';
const SUB = '01a28a5c-0000-7000-8000-000000000001';
const FIRST = path.join(DAY, `rollout-2026-12-18T12-07-54-${PARENT}.jsonl`);
const SEGMENT = path.join(DAY, `rollout-2026-12-18T12-20-00-${PARENT}_01a28a60-0000-7000-8000-000000000002.jsonl`);
const SUBAGENT = path.join(DAY, `rollout-2026-12-18T12-09-00-${SUB}.jsonl`);

/** The fixture's token_usage_records: input (cached and write included), cached, write, output. */
const FIRST_CALLS = [[23429, 0, 23426, 322], [23943, 23426, 514, 62], [24062, 23940, 119, 107], [24100, 24000, 50, 60], [24216, 24059, 154, 40], [24332, 24213, 116, 9]];
const SEGMENT_CALLS = [[300000, 290000, 5000, 100], [1000, 0, 0, 10]];
const SUB_CALLS = [[31900, 24464, 7433, 147]];
const usageOf = ([input, cached, write, output]: number[]): Usage => ({ input: input - cached - write, cacheRead: cached, cacheWrite: write, output });
const costs = (calls: number[][]) => calls.reduce((n, c) => n + costOf('gpt-6.3-astra', usageOf(c)), 0);

function stats() {
  const store = new ProjectStore(path.join(FIXTURE, 'no-claude-logs'), PROJECT);
  store.refresh(new CodexIndex(FIXTURE).read());
  return store.stats();
}

/** Feeds a log's lines one at a time; returns the stats after each. */
function feed(file: string): ReturnType<typeof snapshot>[] {
  const log = new ChatLog([{ file: 'none', reader: () => codexRows(PARENT) }], PARENT);
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    log.ingest(line + '\n');
    return snapshot(log);
  });
}
const snapshot = (log: ChatLog) => ({ turnOpen: log.stats.turnOpen, askingOwner: log.stats.askingOwner, calls: log.stats.calls });

test("a project's Codex chats: VS Code chats in its folder, a subagent folded into its parent, segments read as one chat", () => {
  const all = stats();
  assert.deepEqual(all.map(s => s.id).sort(), [PARENT, CHILD]);
  const s = all.find(c => c.id === PARENT)!;
  assert.equal(s.calls, FIRST_CALLS.length + SEGMENT_CALLS.length + SUB_CALLS.length);
  const calls = [...FIRST_CALLS, ...SEGMENT_CALLS, ...SUB_CALLS].map(usageOf);
  assert.deepEqual(s.totals, {
    input: calls.reduce((n, u) => n + u.input, 0), cacheRead: calls.reduce((n, u) => n + u.cacheRead, 0),
    cacheWrite: calls.reduce((n, u) => n + u.cacheWrite, 0), output: calls.reduce((n, u) => n + u.output, 0),
  });
  assert.ok(Math.abs(s.costUsd - costs([...FIRST_CALLS, ...SEGMENT_CALLS, ...SUB_CALLS])) < 1e-9);
  // The chat's own latest call, not the subagent's: 1000 tokens read.
  assert.equal(s.contextNow, 1000);
  assert.equal(s.model, 'gpt-6.3-astra');
  assert.equal(s.lastReply, 'Going with A.');
  assert.equal(s.interruptedAt, Date.parse('2026-12-18T18:20:30Z'));
});

test("a subagent's calls count in its parent's tokens and cost, never in its size", () => {
  const log = new ChatLog([{ file: FIRST, reader: () => codexRows(PARENT) }, { file: SUBAGENT, reader: () => codexRows(SUB), folded: true }], PARENT);
  log.update();
  assert.equal(log.stats.calls, FIRST_CALLS.length + 1);
  // The subagent read 31,900 tokens; the chat's largest call read 24,332.
  assert.equal(log.stats.contextPeak, 24332);
  assert.equal(log.stats.lastReply, 'STOP-HOOK-SEEN');
});

test("a Codex chat's card: its role, phase and step from the relay prompt, its turn closed, its relay messages filed", () => {
  const all = stats();
  const board = buildBoard(all, new Map(), {});
  const cards = [...board.unsorted, ...board.phases.flatMap(p => Object.values(p.columns).flat())];
  const card = cards.find(c => c.id === PARENT)!;
  assert.equal(card.role, 'developer');
  assert.equal(card.phase, 'B9');
  assert.equal(card.step, 'B9a');
  assert.equal(card.turnOpen, false);
  assert.equal(card.waitingForOwner, false);
  const s = all.find(c => c.id === PARENT)!;
  assert.deepEqual(s.relay.map(m => [m.kind, m.toChatId]), [
    ['create', 'b2c0aada-7e94-470b-9231-97bb96687d7f'],
    ['send', 'fd87f0d1-c30e-4e09-90da-6f13c865fb5b'],
  ]);
  const sent = relayEntries(board, all).find(e => e.message.kind === 'send')!;
  assert.equal(sent.phase, 'B9');
  assert.equal(sent.message.header?.from, 'developer');
  assert.equal(sent.message.header?.step, 'B9a');
  assert.equal(sent.message.header?.to, 'director');
  assert.equal(sent.message.messageId, 'm-1');
  assert.equal(sent.message.at, Date.parse('2026-12-18T18:08:35Z'));
});

test('a Codex turn: open from task_started until task_complete; open while its last call made no tool call', () => {
  const steps = feed(FIRST);
  assert.equal(steps[1].turnOpen, true);
  assert.equal(steps.at(-2)!.turnOpen, true);
  assert.equal(steps.at(-1)!.turnOpen, false);
  assert.equal(steps.at(-1)!.calls, FIRST_CALLS.length);
});

test('request_user_input waits for the owner until its answer; the owner\'s Stop closes the turn', () => {
  const lines = fs.readFileSync(SEGMENT, 'utf8').split('\n').filter(Boolean);
  const steps = feed(SEGMENT);
  const asked = lines.findIndex(l => l.includes('"request_user_input"'));
  const answered = lines.findIndex(l => l.includes('"call_ask1"') && l.includes('function_call_output'));
  assert.equal(steps[asked + 1].askingOwner, true);
  assert.equal(steps[answered - 1].askingOwner, true);
  assert.equal(steps[answered].askingOwner, false);
  assert.equal(steps[answered].turnOpen, true);
  assert.equal(steps.at(-1)!.turnOpen, false);
});

test("an archived Codex chat: archived by its log's folder with no VS Code record, else by VS Code's flag", () => {
  const all = stats();
  const archived = (titles: Map<string, any>) => buildBoard(all, titles, {}).unsorted.concat(buildBoard(all, titles, {}).phases.flatMap(p => Object.values(p.columns).flat()))
    .find(c => c.id === CHILD)!.archived;
  assert.equal(archived(new Map()), true);
  assert.equal(archived(new Map([[CHILD, { archived: false }]])), false);
});

test("Copilot's rates: each tier of a model with a long-context row, the long row once input passes its threshold", () => {
  const at = (input: number): Usage => ({ input, cacheRead: 0, cacheWrite: 0, output: 1e6 });
  // GPT-6.3 Astra: <= 272K at 8 / 40, past it 16 / 60 for the whole call.
  assert.equal(costOf('gpt-6.3-astra', at(272000)), 272000 * 8 / 1e6 + 40);
  assert.equal(costOf('gpt-6.3-astra', at(272001)), 272001 * 16 / 1e6 + 60);
  // Input counts cached and written tokens too.
  assert.equal(costOf('gpt-6.3-astra', { input: 1, cacheRead: 200000, cacheWrite: 72000, output: 0 }), (1 * 16 + 200000 * 0.8 + 72000 * 20) / 1e6);
  // Claude Haiku 5.5: <= 100K at 0.10 / 0.50, past it 0.50 / 2.50.
  assert.equal(costOf('claude-haiku-5-5', at(100000)), 100000 * 0.1 / 1e6 + 0.5);
  assert.equal(costOf('claude-haiku-5-5', at(100001)), 100001 * 0.5 / 1e6 + 2.5);
  // Rows Copilot prices apart: Sonnet 5.5's cached input, Sonnet 5, Fable 5.2 beside Fable 5.1.
  assert.equal(costOf('claude-sonnet-5-5', { input: 0, cacheRead: 1e6, cacheWrite: 0, output: 0 }), 0.1);
  assert.equal(costOf('claude-sonnet-5', at(1e6)), 2 + 10);
  assert.equal(costOf('claude-fable-5-2', at(1e6)), 8 + 40);
  assert.equal(costOf('claude-fable-5-1', at(1e6)), 10 + 50);
  // GPT-5.2, not in Copilot's table, at OpenAI's list price; any other unknown model as Opus 5.5.
  assert.equal(costOf('gpt-5.2', at(1e6)), 1.75 + 14);
  assert.equal(costOf('some-new-model', at(1e6)), 4 + 20);
});

test('a new segment of a Codex chat is read with the rest when it appears', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-codex-'));
  try {
    const day = path.join(root, 'sessions', '2026', '12', '18');
    fs.mkdirSync(day, { recursive: true });
    fs.copyFileSync(FIRST, path.join(day, path.basename(FIRST)));
    const index = new CodexIndex(root);
    const store = new ProjectStore(path.join(root, 'none'), PROJECT);
    store.refresh(index.read());
    assert.equal(store.stats()[0].calls, FIRST_CALLS.length);
    fs.copyFileSync(SEGMENT, path.join(day, path.basename(SEGMENT)));
    assert.equal(store.refresh(index.read()), true);
    assert.equal(store.stats()[0].calls, FIRST_CALLS.length + SEGMENT_CALLS.length);
    assert.equal(store.stats()[0].firstPrompt.startsWith('[B9 director → developer B9a]'), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
