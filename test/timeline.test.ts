import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { MESSAGE_SEPARATOR } from '../src/conductor/protocol';
import { framing, SessionTimeline } from '../src/timeline';

test('a session transcript read as turns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-tl-'));
  try {
    const cwd = path.join(dir, 'game');
    const file = path.join(dir, 's.jsonl');
    let t = 0;
    const at = () => new Date(Date.UTC(2026, 11, 11, 8, 0, t++)).toISOString();
    const user = (content: unknown, extra: object = {}) => JSON.stringify({ type: 'user', timestamp: at(), cwd, message: { role: 'user', content }, ...extra });
    const assistant = (id: string, content: object[]) => JSON.stringify({ type: 'assistant', timestamp: at(), message: { id, model: 'claude-opus-5-5', content, usage: {} } });
    const opening = `[Z2 developer]\nYou are the developer.${MESSAGE_SEPARATOR}The director writes (saved as handoff/Z2/001-director.md):\n\nStep Z2: distance map.`;
    fs.writeFileSync(file, [
      user(opening),
      assistant('m1', [{ type: 'text', text: 'Reading the plan.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(cwd, 'docs', 'plan.md') } }]),
      user([{ type: 'tool_result', tool_use_id: 't1', content: '...' }]),
      assistant('m2', [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: path.join(cwd, 'sim', 'Map.cs') } }]),
      user([{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }], {
        toolUseResult: { filePath: path.join(cwd, 'sim', 'Map.cs'), structuredPatch: [{ lines: ['-a', '+b', '+c'] }] },
      }),
      assistant('m3', [{ type: 'text', text: 'Plan: build the map.' }]),
      user('The owner writes:\n\nApproved.'),
      assistant('m4', [{ type: 'text', text: 'Committed.' }]),
      '',
    ].join('\n'));

    const timeline = new SessionTimeline(file);
    assert.equal(timeline.update(), true);
    const [plan, build] = timeline.turns;
    assert.equal(timeline.turns.length, 2);
    assert.equal(plan.from, 'director');
    assert.equal(plan.message, 'Step Z2: distance map.');
    assert.equal(plan.tools, 2);
    assert.deepEqual(plan.items.map(i => i.kind), ['text', 'tool', 'tool', 'edit', 'text']);
    assert.deepEqual(plan.items[3], { kind: 'edit', at: plan.items[3].at, file: 'sim/Map.cs', added: 2, removed: 1, toolUseId: 't2', created: false });
    assert.equal(plan.reply, 'Plan: build the map.');
    assert.equal(plan.model, 'claude-opus-5-5');
    assert.ok(plan.endedAt > plan.startedAt);
    assert.equal(build.from, 'owner');
    assert.equal(build.reply, 'Committed.');
    assert.equal(timeline.update(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('who sent a prompt', () => {
  assert.deepEqual(framing('The auditor writes:\n\nVerdict: sound.'), { from: 'auditor', message: 'Verdict: sound.' });
  assert.equal(framing('Your session has reached 260k tokens and is being replaced').from, 'conductor');
  // A chat started by hand is the owner's.
  assert.deepEqual(framing('Step Z1: zombies.'), { from: 'owner', message: 'Step Z1: zombies.' });
});
