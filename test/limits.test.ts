import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { templateChanges } from '../src/relay/install';
import { activeMs, relayLimits } from '../src/relay/limits';
import { readCharter, relayViews } from '../src/relay/view';
import { countText, EventTracker, stopEvents } from '../src/events';
import { ChatLog, ChatStats } from '../src/transcripts';
import { chat as baseChat } from './helpers';

const min = 60 * 1000;
const hour = 60 * min;
const t0 = Date.parse('2026-12-11T10:00:00Z');
const at = (ms: number) => new Date(t0 + ms).toISOString();
const root = path.join(__dirname, '..', '..');

test('a chat\'s turns are recorded as busy intervals; an open turn has no end yet', () => {
  const log = new ChatLog('t.jsonl', 'chat');
  const rows = [
    { type: 'user', timestamp: at(0), message: { role: 'user', content: 'Build it.' } },
    { type: 'assistant', timestamp: at(20 * min), message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'user', timestamp: at(60 * min), message: { role: 'user', content: 'Go on.' } },
  ];
  log.ingest(rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  assert.deepEqual(log.stats.busy, [{ from: t0, to: t0 + 20 * min }, { from: t0 + 60 * min }]);
});

const chat = (id: string, firstPrompt: string, busy: ChatStats['busy'], extra: Partial<ChatStats> = {}) =>
  baseChat(id, firstPrompt, { firstAt: busy[0]?.from ?? t0, lastAt: busy.at(-1)?.to ?? t0, busy, ...extra });

test('active time is the union of the phase\'s busy turns since the step started', () => {
  const cards = buildBoard([
    chat('dir', '[Z2 director]', [{ from: t0, to: t0 + 10 * min }, { from: t0 + 50 * min, to: t0 + 60 * min }]),
    chat('dev', '[Z2 director → developer Z2a] reply-to: x', [{ from: t0 + 5 * min, to: t0 + 40 * min }, { from: t0 + 2 * hour }]),
  ], new Map(), {}).phases[0];
  const all = Object.values(cards.columns).flat();
  // 0-40 overlapping, 50-60, then the open turn from 2 h to now (2 h 30): 40 + 10 + 30 minutes. The gap 60-120 (waiting for the owner) is not counted.
  assert.equal(activeMs(all, t0, t0 + 150 * min), 80 * min);
  assert.equal(activeMs(all, t0 + 30 * min, t0 + 150 * min), 50 * min);
});

test('the time cap stops the relay; the owner\'s Resume gives the step a fresh cap', () => {
  const stats = [
    chat('dir', '[Z2 director]', [{ from: t0, to: t0 + 4 * hour }]),
    chat('dev', '[Z2 director → developer Z2a] reply-to: x', [{ from: t0, to: t0 + 4 * hour }], { stepStarts: [{ step: 'Z2a', at: t0 }] }),
  ];
  const group = buildBoard(stats, new Map(), {}).phases[0];
  const caps = { stepHours: 3, stepsPerRun: 3 };
  const before = relayLimits(group, caps, undefined, t0 + 2 * hour);
  assert.deepEqual(before.clock, { step: 'Z2a', activeMs: 2 * hour, capMs: 3 * hour });
  assert.equal(before.stop, undefined);
  const after = relayLimits(group, caps, undefined, t0 + 3 * hour + 1);
  assert.equal(after.stop, 'Step Z2a has run 3h 0m of active time, past its 3-hour cap.');
  const resumed = relayLimits(group, caps, { step: 'Z2a', at: t0 + 3 * hour + 5 * min }, t0 + 4 * hour);
  assert.equal(resumed.stop, undefined);
  assert.equal(resumed.clock!.activeMs, 55 * min);
});

test('a hand-over keeps the step clock and its Resume; only a new step code restarts it', () => {
  const stats = [
    chat('dev', '[Z2 director → developer Z2a] reply-to: x', [{ from: t0, to: t0 + hour }], { stepStarts: [{ step: 'Z2a', at: t0 }], costUsd: 60 }),
    chat('dev2', '[Z2 developer Z2a → developer Z2a] reply-to: x', [{ from: t0 + hour, to: t0 + 2 * hour }], { stepStarts: [{ step: 'Z2a', at: t0 + hour }] }),
    chat('dev3', '[Z2 developer → developer] reply-to: x', [{ from: t0 + 2 * hour, to: t0 + 3 * hour + 1 }]),
  ];
  const caps = { stepHours: 3, stepsPerRun: 3, costUsd: 50 };
  const group = buildBoard(stats, new Map(), {}).phases[0];
  const limits = relayLimits(group, caps, undefined, t0 + 3 * hour + 1);
  assert.deepEqual(limits.clock, { step: 'Z2a', activeMs: 3 * hour + 1, capMs: 3 * hour });
  assert.match(limits.stop ?? '', /^Step Z2a has run 3h 0m/);
  const resumed = relayLimits(group, { ...caps, stepHours: 4 }, { step: 'Z2a', at: t0 + 30 * min }, t0 + 3 * hour + 1);
  assert.equal(resumed.stop, undefined, 'the Resume of Z2a still holds over the cost cap after both hand-overs');
  stats.push(chat('dev4', '[Z2 director → developer Z2b] reply-to: x', [{ from: t0 + 4 * hour, to: t0 + 5 * hour }], { stepStarts: [{ step: 'Z2b', at: t0 + 4 * hour }] }));
  const next = relayLimits(buildBoard(stats, new Map(), {}).phases[0], caps, undefined, t0 + 5 * hour);
  assert.deepEqual(next.clock, { step: 'Z2b', activeMs: hour, capMs: 3 * hour });
});

test('a step that turns quick, or back, keeps its clock: "Z2c" and "Z2c-quick" are one step', () => {
  const stats = [chat('dev', '[Z2 director → developer Z2c] reply-to: x', [{ from: t0, to: t0 + 3 * hour + 1 }], {
    stepStarts: [{ step: 'Z2c', at: t0 }, { step: 'Z2c-quick', at: t0 + hour }, { step: 'Z2c', at: t0 + 2 * hour }],
  })];
  const limits = relayLimits(buildBoard(stats, new Map(), {}).phases[0], { stepHours: 3, stepsPerRun: 3 }, undefined, t0 + 3 * hour + 1);
  assert.deepEqual(limits.clock, { step: 'Z2c', activeMs: 3 * hour + 1, capMs: 3 * hour });
  assert.match(limits.stop ?? '', /^Step Z2c has run 3h 0m/);
});

test('the cost cap stops the relay; Resume lets the current step finish, and the next step stops again', () => {
  const stats = [
    chat('dir', '[Z2 director]', [{ from: t0, to: t0 + hour }], { costUsd: 30 }),
    chat('dev', '[Z2 director → developer Z2a] reply-to: x', [{ from: t0, to: t0 + hour }], { costUsd: 25, stepStarts: [{ step: 'Z2a', at: t0 }] }),
  ];
  const caps = { stepHours: 3, stepsPerRun: 3, costUsd: 50 };
  const group = buildBoard(stats, new Map(), {}).phases[0];
  assert.equal(relayLimits(group, caps, undefined, t0 + hour).stop, 'Phase Z2 has cost $55.00 at list price, past its $50.00 cap.');
  assert.equal(relayLimits(group, caps, { step: 'Z2a', at: t0 + hour }, t0 + hour).stop, undefined);
  stats[1].stepStarts.push({ step: 'Z2b', at: t0 + 2 * hour });
  const next = buildBoard(stats, new Map(), {}).phases[0];
  assert.match(relayLimits(next, caps, { step: 'Z2a', at: t0 + hour }, t0 + 2 * hour).stop ?? '', /past its \$50.00 cap/);
  assert.equal(relayLimits(group, { ...caps, costUsd: undefined }, undefined, t0 + hour).stop, undefined);
});

test('the charter\'s caps are read in both wordings; absent ones are left to the settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-charter-'));
  const write = (text: string) => {
    fs.mkdirSync(path.join(dir, 'handoff', 'Z2'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'handoff', 'Z2', 'charter.md'), text);
  };
  try {
    write('Status: approved\n- Review rounds per plan or report: 3\n- Cost cap: none in dollars (A2c adds the cost line).\n- Time cap: 3 hours per step (D4).\n');
    assert.deepEqual([readCharter(dir, 'Z2').costUsd, readCharter(dir, 'Z2').stepHours, readCharter(dir, 'Z2').stepsPerRun], [null, 3, undefined], '"none" is read as no cap');
    write('Status: approved\nSteps per run: 2\n- Cost cap: $40\n- Time cap per step: 1.5 hours\n');
    assert.deepEqual([readCharter(dir, 'Z2').costUsd, readCharter(dir, 'Z2').stepHours, readCharter(dir, 'Z2').stepsPerRun], [40, 1.5, 2]);
    write('Status: draft\n- Cost cap: <none | $...>\n- Time cap per step: <hours>\n');
    assert.deepEqual([readCharter(dir, 'Z2').costUsd, readCharter(dir, 'Z2').stepHours], [undefined, undefined]);
    write('Status: approved\n- Cost cap: $1,500\n- Time cap: 90 minutes\n');
    assert.deepEqual([readCharter(dir, 'Z2').costUsd, readCharter(dir, 'Z2').stepHours], [1500, 1.5]);
    write('# Phase Z2 charter\n\nStatus: approved\n\n## Goal\nZombies that **wander**. Then more.\n');
    assert.equal(readCharter(dir, 'Z2').goal?.line, 'Zombies that wander');
    write('Status: approved\n- Cost cap: 50 dollars\n- Time cap: none\n');
    assert.deepEqual([readCharter(dir, 'Z2').costUsd, readCharter(dir, 'Z2').stepHours], [50, null]);
    assert.equal(readCharter(dir, 'Z2').goal, undefined);
    const board = buildBoard([chat('dev', '[Z2 director → developer Z2a] reply-to: x', [{ from: t0, to: t0 + 10 * hour }])], new Map(), {});
    const settings = { limitTokens: 250000, capTokens: 500000, noReplyMs: 10 * min, stepHours: 3, stepsPerRun: 3 };
    const views = relayViews(board, [], new Map(), () => readCharter(dir, 'Z2'), settings, t0 + 10 * hour);
    assert.equal(views.get('Z2')?.caps.stepHours, undefined, '"none" in the charter wins over the 3-hour setting');
    assert.equal(views.get('Z2')?.stop, undefined, 'no time stop after 10 hours');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the setup writes the owner\'s settings into the project\'s charter template', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  try {
    const charter = templateChanges(path.join(root, 'templates'), project, { stepHours: 2, stepsPerRun: 4 })
      .find(c => c.file.endsWith('/charter.md'))!.content;
    assert.match(charter, /^Steps per run: 4$/m);
    assert.match(charter, /^- Time cap per step: 2 hours$/m);
    const plain = templateChanges(path.join(root, 'templates'), project).find(c => c.file.endsWith('/charter.md'))!.content;
    assert.equal(plain, fs.readFileSync(path.join(root, 'templates', 'charter.md'), 'utf8'));
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('a stopped relay raises one pop-up per stopped step, opening the director', () => {
  const stats = [
    chat('dir', '[Z2 director]', [{ from: t0, to: t0 + 4 * hour }]),
    chat('dev', '[Z2 director → developer Z2a] reply-to: x', [{ from: t0, to: t0 + 4 * hour }], { stepStarts: [{ step: 'Z2a', at: t0 }] }),
  ];
  const settings = { limitTokens: 250000, capTokens: 500000, noReplyMs: 10 * min, stepHours: 3, stepsPerRun: 3 };
  const charter = { status: 'approved' as const, rounds: 3, file: '' };
  const at = (now: number) => {
    const board = buildBoard(stats, new Map(), {});
    for (const [name, view] of relayViews(board, [], new Map(), () => charter, settings, now)) {
      board.phases.find(p => p.name === name)!.relay = view;
    }
    return stopEvents('Game', board.phases, now);
  };
  assert.deepEqual(at(t0 + 2 * hour), []);
  const [first] = at(t0 + 3 * hour + min);
  assert.equal(first.kind, 'stop');
  assert.equal(first.card.id, 'dir');
  assert.match(first.text, /^Game: Step Z2a has run 3h 1m .* The relay is stopped for you; resume it on the board\.$/);
  const tracker = new EventTracker();
  tracker.update([first]);
  assert.equal(tracker.update(at(t0 + 3 * hour + 30 * min)).length, 0, 'the minutes in the text move on; the event is the same');
  assert.equal(countText([first]), '1 relay stopped');
});
