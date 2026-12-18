import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { readHistory } from '../src/relay/hold';
import { holdRelayChat } from '../src/relay/hooks';
import { DEFAULT_MINUTES, estimate, heldNow, recordCompleted, Run, timerPrompt, wakePrompt } from '../src/runs';
import { ChatLog } from '../src/transcripts';
import { chat } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { runAlert, timerAlert, ALERT_FACTOR } = require('../../media/runs.js');

const T0 = Date.parse('2026-12-15T02:00:00Z');
const at = (min: number) => new Date(T0 + min * 60000).toISOString();
const MIN = 60000;

/** The rows a chat writes when it starts a background command, as measured in the B1c probe. */
const launch = (id: string, min: number, input: object, taskId = `task-${id}`) => [
  { type: 'assistant', timestamp: at(min), message: { id: `m-${id}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input }] } },
  {
    type: 'user', timestamp: at(min), toolUseResult: { stdout: '', backgroundTaskId: taskId },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: ${taskId}. Output is being written to: C:\\tmp\\tasks\\${taskId}.output. You will be notified when it completes.` }] },
  },
];
const ended = (taskId: string, min: number, status = 'completed') => ({
  type: 'queue-operation', operation: 'enqueue', timestamp: at(min),
  content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>x</tool-use-id>\n<status>${status}</status>\n<summary>Background command</summary>\n</task-notification>`,
});
const wakeup = (id: string, min: number, seconds: number, prompt: string) => [
  { type: 'assistant', timestamp: at(min), message: { id: `m-${id}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'ScheduleWakeup', input: { delaySeconds: seconds, prompt } }] } },
  { type: 'user', timestamp: at(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Next wakeup scheduled for 20:55:00 (in ${seconds}s). If you owe the user a status update` }] } },
];
const prompt = (text: string, min: number) => ({ type: 'user', timestamp: at(min), message: { role: 'user', content: [{ type: 'text', text }] } });
const suite = { command: 'npm test', description: 'Full suite (~12 min)', run_in_background: true };

function logOf(rows: object[]): ChatLog {
  const log = new ChatLog('none', 'a');
  log.ingest(rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return log;
}

test('a background call registers a run from the transcript alone; a foreground call does not', () => {
  const log = logOf([
    ...launch('t1', 0, suite),
    { type: 'assistant', timestamp: at(1), message: { id: 'm2', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', timestamp: at(1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'a b' }] } },
  ]);
  assert.deepEqual(log.stats.runs, [{
    taskId: 'task-t1', command: 'npm test', label: 'Full suite (~12 min)', startedAt: T0, outputFile: 'C:\\tmp\\tasks\\task-t1.output',
  }]);
});

test('the completion notice ends a run with its status', () => {
  const log = logOf([...launch('t1', 0, suite), ...launch('t2', 1, suite), ended('task-t1', 10), ended('task-t2', 11, 'stopped')]);
  assert.deepEqual(log.stats.runs.map(r => [r.endedAt, r.status]), [[T0 + 10 * MIN, 'completed'], [T0 + 11 * MIN, 'stopped']]);
});

test('a notice queued before its run registers still ends it (a quick run, as measured in B1k)', () => {
  const [call, result] = launch('t1', 0, suite);
  const log = logOf([call, ended('task-t1', 0), result]);
  assert.deepEqual(log.stats.runs.map(r => [r.endedAt, r.status]), [[T0, 'completed']]);
});

test('a timer is due at its result time plus its delay, and clears on the first line after that', () => {
  const rows = wakeup('w1', 0, 170, 'PROBE D WOKE');
  assert.deepEqual(logOf(rows).stats.wakeup, { prompt: 'PROBE D WOKE', setAt: T0, due: T0 + 170000 });
  assert.ok(logOf([...rows, prompt('still early', 2)]).stats.wakeup, 'a line before the due time leaves it pending');
  assert.equal(logOf([...rows, prompt('PROBE D WOKE', 3)]).stats.wakeup, undefined);
});

test('the estimate: minutes named in the description, else the median of the last 5 runs of the command, else 10 minutes', () => {
  const run = (command: string, label: string): Run => ({ taskId: 'x', command, label, startedAt: T0 });
  const history = [3, 30, 4, 5, 6, 7].map((minutes, i) => ({ taskId: `h${i}`, command: 'dotnet  test', minutes }));
  assert.deepEqual(estimate(run('npm test', 'Full suite (~12 min)'), history), { minutes: 12, source: 'named' });
  assert.deepEqual(estimate(run('npm test', 'Slow suite, about 25 minutes'), history), { minutes: 25, source: 'named' });
  // The last five are 30, 4, 5, 6, 7: median 6. Whitespace does not change the command.
  assert.deepEqual(estimate(run('dotnet test', 'Run the suite'), history), { minutes: 6, source: 'usual' });
  assert.deepEqual(estimate(run('cargo test', 'Run the suite'), history), { minutes: DEFAULT_MINUTES, source: 'default' });
  assert.equal(DEFAULT_MINUTES, 10);
});

test('the hold has three end marks: the run ends, twice its estimate, and 60 minutes', () => {
  const held = (rows: object[], min: number) => heldNow(logOf(rows).stats, [], T0 + min * MIN).runs.map(r => r.taskId);
  const rows = launch('t1', 0, suite);
  assert.deepEqual(held(rows, 5), ['task-t1']);
  assert.deepEqual(held([...rows, ended('task-t1', 6)], 7), [], 'ended');
  assert.deepEqual(held(rows, 23.9), ['task-t1']);
  assert.deepEqual(held(rows, 24), [], 'twice the named 12 minutes');
  const long = launch('t2', 0, { ...suite, description: 'Soak (~45 min)' });
  assert.deepEqual(held(long, 59.9), ['task-t2']);
  assert.deepEqual(held(long, 60), [], 'the 60-minute cap comes before twice 45');
});

test('an interrupted turn ends the hold of the runs and timers set before it', () => {
  const rows = [...launch('t1', 0, suite), ...wakeup('w1', 0, 600, 'go on')];
  assert.equal(heldNow(logOf(rows).stats, [], T0 + MIN).runs.length, 1);
  assert.ok(heldNow(logOf(rows).stats, [], T0 + MIN).wakeup);
  const stopped = heldNow(logOf([...rows, prompt('[Request interrupted by user]', 0.5)]).stats, [], T0 + MIN);
  assert.deepEqual([stopped.runs.length, stopped.wakeup], [0, undefined]);
});

test('a timer is held until it is due', () => {
  const rows = wakeup('w1', 0, 170, 'go on');
  assert.ok(heldNow(logOf(rows).stats, [], T0 + 169000).wakeup);
  assert.equal(heldNow(logOf(rows).stats, [], T0 + 170000).wakeup, undefined);
});

test('the history keeps completed runs once each, the last 50', () => {
  const log = logOf([...launch('t1', 0, suite), ended('task-t1', 9), ...launch('t2', 10, suite), ended('task-t2', 11, 'failed'), ...launch('t3', 12, suite)]);
  const once = recordCompleted([], log.stats.runs);
  assert.deepEqual(once, [{ taskId: 'task-t1', command: 'npm test', minutes: 9 }]);
  assert.equal(recordCompleted(once, log.stats.runs), once, 'nothing new: the same list');
  const many = Array.from({ length: 60 }, (_, i) => ({ taskId: `h${i}`, command: 'c', minutes: 1 }));
  assert.equal(recordCompleted(many, log.stats.runs).length, 50);
  assert.equal(recordCompleted(many, log.stats.runs).at(-1)?.taskId, 'task-t1');
});

test('the wake prompt names the run, its task, its output and what to do', () => {
  const run: Run = { taskId: 'b9pr4hw1v', command: 'npm test', label: 'Full suite (~12 min)', startedAt: T0, outputFile: 'C:\\tmp\\b9.output' };
  const late = wakePrompt(run);
  for (const part of [/^\[Agent Organizer\]/, /"Full suite \(~12 min\)"/, /b9pr4hw1v/, /C:\\tmp\\b9\.output/, /past its expected finish/, /run it again in the background/, /carry on/]) {
    assert.match(late, part);
  }
  assert.match(wakePrompt({ ...run, status: 'stopped', endedAt: T0 + MIN }), /was stopped when this chat was released/);
  assert.match(timerPrompt({ prompt: 'Check the build', setAt: T0, due: T0 + MIN }), /wake-up .* was missed[\s\S]*Its prompt was: Check the build/);
});

test('the board alerts past 1.5 times the estimate or when stopped, and when a timer is 2 minutes overdue', () => {
  const run = { startedAt: T0, minutes: 10 };
  assert.equal(ALERT_FACTOR, 1.5);
  assert.equal(runAlert(run, T0 + 15 * MIN), '');
  assert.equal(runAlert(run, T0 + 15 * MIN + 1), 'late');
  assert.equal(runAlert({ ...run, status: 'stopped' }, T0 + MIN), 'stopped');
  assert.equal(timerAlert({ due: T0 }, T0 + 2 * MIN), '');
  assert.equal(timerAlert({ due: T0 }, T0 + 2 * MIN + 1), 'missed');
});

const DEV = '[Z2 director → developer Z2a] reply-to: x\nStep Z2a: build it';

test('a card lists its running and stopped runs with their estimates, and its pending timer', () => {
  const log = logOf([...launch('t1', 0, suite), ...launch('t2', 1, { ...suite, description: 'Build' }), ended('task-t2', 2),
    ...launch('t3', 3, suite), ended('task-t3', 4, 'stopped'), ...wakeup('w1', 4, 600, 'go on')]);
  const history = [{ taskId: 'h', command: 'npm test', minutes: 8 }];
  const stats = { runs: log.stats.runs, wakeup: log.stats.wakeup, lastAt: T0 + 4 * MIN };
  const board = buildBoard([chat('a', DEV, stats), chat('b', 'Install godot', stats)], new Map(), {}, history);
  const [card] = board.phases[0].columns.developer;
  // The owner's own chats behave as before: no runs, no timer (owner's answer, B1c).
  assert.deepEqual([board.unsorted[0].runs, board.unsorted[0].wakeup], [[], undefined]);
  assert.deepEqual(card.runs?.map(r => [r.taskId, r.minutes, r.source, r.status]), [['task-t1', 12, 'named', undefined], ['task-t3', 12, 'named', 'stopped']]);
  assert.equal(card.wakeup?.prompt, 'go on');
});

/** The rows of a chat's own TaskStop: a success as in the Z5 chats (B1j), a failure as in the B1j probe. */
const taskStop = (id: string, taskId: string, min: number, ok = true) => [
  { type: 'assistant', timestamp: at(min), message: { id: `m-${id}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'TaskStop', input: { task_id: taskId } }] } },
  ok ? {
    type: 'user', timestamp: at(min), toolUseResult: { message: `Successfully stopped task: ${taskId} (npm test)`, task_id: taskId, task_type: 'local_bash', command: 'npm test' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify({ message: `Successfully stopped task: ${taskId} (npm test)`, task_id: taskId }) }] },
  } : {
    type: 'user', timestamp: at(min), toolUseResult: `Error: No task found with ID: ${taskId}`,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `<tool_use_error>No task found with ID: ${taskId}</tool_use_error>` }] },
  },
];
const cardRuns = (runs: Run[]) => buildBoard([chat('a', DEV, { runs, lastAt: T0 + 6 * MIN })], new Map(), {}, []).phases[0].columns.developer[0].runs;

test('a run the chat stops itself ends: not held, not on the board, not in the history', () => {
  const runs = logOf([...launch('t1', 0, suite), ...taskStop('s1', 'task-t1', 5)]).stats.runs;
  assert.equal(runs[0].endedAt, T0 + 5 * MIN);
  assert.deepEqual(heldNow({ runs }, [], T0 + 6 * MIN).runs, []);
  assert.deepEqual(cardRuns(runs), []);
  const history = [{ taskId: 'h', command: 'npm test', minutes: 8 }];
  assert.equal(recordCompleted(history, runs), history);
});

test('a failed TaskStop leaves the run open', () => {
  const runs = logOf([...launch('t1', 0, suite), ...taskStop('s1', 'task-t1', 5, false)]).stats.runs;
  assert.equal(runs[0].endedAt, undefined);
  assert.deepEqual(heldNow({ runs }, [], T0 + 6 * MIN).runs.map(r => r.taskId), ['task-t1']);
  assert.deepEqual(cardRuns(runs)?.map(r => r.taskId), ['task-t1']);
});

test("a run killed by the owner's Stop raises no alert; one started after the Stop still does (B1 handover 2)", () => {
  const { runs, interruptedAt } = logOf([
    ...launch('t1', 0, suite), prompt('[Request interrupted by user]', 4.5), ended('task-t1', 4.5, 'killed'),
    ...launch('t2', 4.6, suite), ended('task-t2', 5, 'killed'),
  ]).stats;
  const card = buildBoard([chat('a', DEV, { runs, interruptedAt, lastAt: T0 + 5 * MIN })], new Map(), {}, []).phases[0].columns.developer[0];
  assert.deepEqual(card.runs.map(r => r.taskId), ['task-t2']);
});

test('the Stop hook holds a relay chat while its run goes on, says when it ends, and stops holding after; other chats are not held', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hold-'));
  try {
    const file = path.join(dir, 'chat.jsonl');
    const write = (rows: object[]) => fs.appendFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    write([prompt(DEV, 0), ...launch('t1', 0, suite)]);
    const input = { session_id: 's', transcript_path: file, stop_hook_active: true };
    // The hook's clock starts at `now` and runs in real time.
    const opts = { waitMs: 200, pollMs: 20, now: T0 + MIN };
    const hold = (i: { session_id: string; transcript_path: string; stop_hook_active: boolean }, project: string, o: typeof opts) => holdRelayChat(i, project, o, path.join(dir, 'state'));
    assert.match(await hold(input, dir, opts) ?? '', /"Full suite \(~12 min\)" \(task task-t1\) is still running, done about .*; end your turn to keep waiting/);
    setTimeout(() => write([ended('task-t1', 9)]), 50);
    assert.match(await hold(input, dir, opts) ?? '', /"Full suite \(~12 min\)" \(task task-t1\) ended \(completed\): read its output, C:\\tmp\\tasks\\task-t1\.output, and carry on/);
    assert.equal(await hold(input, dir, opts), undefined, 'nothing left to hold');
    assert.deepEqual(readHistory(dir), [{ taskId: 'task-t1', command: 'npm test', minutes: 9 }]);
    write(launch('t2', 10, suite));
    assert.match(await hold(input, dir, { ...opts, now: T0 + 34 * MIN - 100 }) ?? '', /passed its hold limit/);
    write(wakeup('w1', 40, 60, 'Check the build'));
    const own = path.join(dir, 'own.jsonl');
    fs.writeFileSync(own, [prompt('Install godot', 0), ...launch('t9', 0, suite)].map(r => JSON.stringify(r)).join('\n') + '\n');
    assert.equal(await hold({ session_id: 'o', transcript_path: own, stop_hook_active: false }, dir, opts), undefined, "the owner's own chat is not held");
    const due = await hold(input, dir, { ...opts, now: T0 + 41 * MIN - 100 }) ?? '';
    assert.match(due, /^Your wake-up is due: Check the build/);
    assert.match(due, /The timer may bring this prompt again once/, 'the timer fires again in a chat still alive (probe D2)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
