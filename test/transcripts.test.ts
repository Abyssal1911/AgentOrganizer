import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { ChatLog } from '../src/transcripts';

const user = (text: string, at: string) => JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'text', text }] } });
const toolResult = (at: string) => JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } });
const assistant = (id: string, at: string, usage: object, content: object[]) =>
  JSON.stringify({ type: 'assistant', timestamp: at, message: { id, model: 'claude-opus-5-5', usage, content } });
const usage = (input: number, read: number, write: number, output: number) =>
  ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output });

test('counts each call once and tracks the chat size', () => {
  const log = new ChatLog('none', 'a');
  log.ingest([
    user('<system-reminder>x</system-reminder>', '2026-12-11T08:00:00Z'),
    user('Step Z1: build it', '2026-12-11T08:00:01Z'),
    // One call written as two lines (text, then a tool call) with the same usage.
    assistant('m1', '2026-12-11T08:00:05Z', usage(10, 0, 50000, 100), [{ type: 'text', text: 'Reading docs.' }]),
    assistant('m1', '2026-12-11T08:00:06Z', usage(10, 0, 50000, 300), [{ type: 'tool_use', name: 'Read' }]),
    toolResult('2026-12-11T08:00:07Z'),
    assistant('m2', '2026-12-11T08:01:00Z', usage(5, 50010, 2000, 500), [{ type: 'text', text: '# Report' }, { type: 'text', text: 'All pass.' }]),
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { id: 's1', model: 'claude-opus-5-5', usage: usage(0, 900000, 0, 0), content: [] } }),
    '',
  ].join('\n'));
  const s = log.stats;
  assert.equal(s.firstPrompt, 'Step Z1: build it');
  assert.equal(s.calls, 2);
  assert.equal(s.contextNow, 5 + 50010 + 2000);
  assert.equal(s.contextPeak, 5 + 50010 + 2000);
  assert.deepEqual(s.totals, { input: 15, cacheRead: 50010, cacheWrite: 52000, output: 800 });
  assert.equal(s.lastReply, '# Report\n\nAll pass.');
  assert.equal(s.firstAt, Date.parse('2026-12-11T08:00:00Z'));
  assert.equal(s.lastAt, Date.parse('2026-12-11T08:01:00Z'));
  // 15*4 + 50010*0.2 + 52000*5 + 800*20 per million.
  assert.ok(Math.abs(s.costUsd - (15 * 4 + 50010 * 0.2 + 52000 * 5 + 800 * 20) / 1e6) < 1e-9);
});

test('reads only appended bytes and waits for a line to finish', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-'));
  const file = path.join(dir, 'c.jsonl');
  try {
    const first = assistant('m1', '2026-12-11T08:00:00Z', usage(1, 0, 100, 1), [{ type: 'text', text: 'one' }]);
    const second = assistant('m2', '2026-12-11T08:00:09Z', usage(1, 100, 900, 1), [{ type: 'text', text: 'two' }]);
    fs.writeFileSync(file, first + '\n' + second.slice(0, 20));
    const log = new ChatLog(file, 'c');
    assert.equal(log.update(), true);
    assert.equal(log.stats.calls, 1);
    assert.equal(log.update(), false);
    fs.appendFileSync(file, second.slice(20) + '\n');
    assert.equal(log.update(), true);
    assert.equal(log.stats.calls, 2);
    assert.equal(log.stats.contextNow, 1001);
    assert.equal(log.stats.lastReply, 'two');
    // A rewrite from scratch is read again from the start.
    fs.writeFileSync(file, first + '\n');
    assert.equal(log.update(), true);
    assert.equal(log.stats.calls, 1);
    assert.equal(log.stats.lastReply, 'one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('counts lines changed in the project and when each call was sent', () => {
  const root = path.resolve('/Work');
  const cwd = path.join(root, 'Game');
  const zombies = path.join(cwd, 'sim', 'Zombies.cs');
  const edit = (at: string, toolUseResult: object) =>
    JSON.stringify({ type: 'user', timestamp: at, cwd, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] }, toolUseResult });
  const log = new ChatLog('none', 'e');
  log.ingest([
    user('Step Z1: build it', '2026-12-11T08:00:00Z'),
    assistant('m1', '2026-12-11T08:00:40Z', usage(1, 0, 100, 1), [{ type: 'tool_use', name: 'Edit' }]),
    edit('2026-12-11T08:00:41Z', {
      filePath: zombies,
      structuredPatch: [{ lines: [' keep', '-old one', '-old two', '+new one', '+new two', '+new three'] }, { lines: ['+added'] }],
    }),
    // A new file: every line counts as added. Paths compare without case.
    edit('2026-12-11T08:00:42Z', { type: 'create', filePath: path.join(cwd, 'sim', 'New.cs').toLowerCase(), content: 'a\nb\nc\n', structuredPatch: [] }),
    // The same file again counts once among files.
    edit('2026-12-11T08:00:43Z', { filePath: zombies, structuredPatch: [{ lines: ['-gone'] }] }),
    // Throwaway probes and memory notes are outside the project.
    edit('2026-12-11T08:00:44Z', { type: 'create', filePath: path.join(root, 'z1-probe', 'Zombies.cs'), content: 'x\ny\n', structuredPatch: [] }),
    edit('2026-12-11T08:00:45Z', { type: 'create', filePath: path.join(root, 'me', '.claude', 'projects', 'g', 'memory', 'note.md'), content: 'x\n', structuredPatch: [] }),
    assistant('m2', '2026-12-11T08:02:00Z', usage(1, 100, 10, 1), [{ type: 'text', text: 'Done.' }]),
    '',
  ].join('\n'));
  assert.deepEqual(log.stats.changes, {
    added: 4 + 3, removed: 3, files: 2,
    byFile: [{ file: 'sim/Zombies.cs', added: 4, removed: 3 }, { file: 'sim/new.cs', added: 3, removed: 0 }],
  });
  // m2 was sent right after the last tool result, not when its reply was written.
  assert.equal(log.stats.lastCallAt, Date.parse('2026-12-11T08:00:45Z'));
});

test('each prompt that opens a step is recorded with its time; a repeat of the same step is not', () => {
  const log = new ChatLog('none', 'a');
  log.ingest([
    user('[A2 director → developer A2c] reply-to: x\nBuild it.', '2026-12-11T08:00:00Z'),
    user('[A2 director → developer A2c] reply-to: x\nPlan approved.', '2026-12-11T08:30:00Z'),
    user('[A2 director → developer] reply-to: x\nReport approved.', '2026-12-11T09:00:00Z'),
    user('Step A2d: polish.', '2026-12-11T10:00:00Z'),
    '',
  ].join('\n'));
  assert.deepEqual(log.stats.stepStarts, [
    { step: 'A2c', at: Date.parse('2026-12-11T08:00:00Z') },
    { step: 'A2d', at: Date.parse('2026-12-11T10:00:00Z') },
  ]);
});

test('the task follows each new step\'s prompt, but not a message to a director', () => {
  const log = new ChatLog('none', 'a');
  const at = '2026-12-11T08:00:00Z';
  log.ingest(user('[Z2 director → developer Z2a] reply-to: x\n\n## Goal\nAdd spawn points.', at) + '\n');
  assert.equal(log.stats.task?.line, 'Add spawn points');
  log.ingest(user('[Z2 director → developer Z2a] reply-to: x\nPlan approved.', at) + '\n');
  assert.equal(log.stats.task?.line, 'Add spawn points');
  log.ingest(user('Step Z2b: zombies that `wander`.', at) + '\n');
  assert.equal(log.stats.task?.line, 'Zombies that wander');

  const director = new ChatLog('none', 'd');
  director.ingest([user('You are the director of phase Z2.', at), user('[Z2 developer Z2a → director] reply-to: x\nPlan: add it.', at), ''].join('\n'));
  assert.equal(director.stats.stepStarts.length, 1);
  assert.equal(director.stats.task?.line, 'You are the director of phase Z2');
});

test('a step that turns quick and back keeps its task line, and its card follows the code', () => {
  const log = new ChatLog('none', 'q');
  const prompts = [
    '[Z2 director → developer Z2c] reply-to: x\n\n## Goal\nFix the typo in the spawn menu.',
    '[Z2 director → developer Z2c-quick] reply-to: x\n\nYes, do it as a quick step; send the one report.',
    '[Z2 director → developer Z2c] reply-to: x\n\nThis has grown past the bound; stop and send a plan.',
  ];
  const titles = prompts.map((text, i) => {
    log.ingest(user(text, `2026-12-11T08:0${i}:00Z`) + '\n');
    assert.equal(log.stats.task?.line, 'Fix the typo in the spawn menu');
    return buildBoard([log.stats], new Map(), {}).phases[0].columns.developer[0].title;
  });
  assert.deepEqual(titles, ['Z2 developer: Z2c', 'Z2 developer: Z2c-quick', 'Z2 developer: Z2c']);
  assert.equal(log.stats.stepStarts.length, 3);
  log.ingest(user('Step Z2d-quick: rename the menu.', '2026-12-11T08:09:00Z') + '\n');
  assert.equal(log.stats.task?.line, 'Rename the menu');
});
