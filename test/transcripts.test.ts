import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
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
