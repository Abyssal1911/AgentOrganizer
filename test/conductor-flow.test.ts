import * as assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { PhaseState, readState, writeDecision } from '../src/conductor/state';

/**
 * A stand-in for the Agent SDK: scripted replies per role, one call through
 * the conductor's PreToolUse hook so its verdict shows in the reply, and a
 * transcript line per call (5,010 tokens of context) so size and cost are real.
 */
const FAKE_SDK = `
import fs from 'node:fs';
import path from 'node:path';
let sessions = 0;
let calls = 0;
export function query({ prompt, options }) {
  return (async function* () {
    const role = /^\\[\\S+ (director|developer|auditor)\\]/.exec(prompt)?.[1] ?? options.resume.split('-')[0];
    const id = options.resume ?? role + '-' + (++sessions);
    yield { type: 'system', subtype: 'init', session_id: id, apiKeySource: 'ANTHROPIC_API_KEY', model: options.model, permissionMode: options.permissionMode };
    if (prompt.includes('SLOW')) {
      // Works until the conductor stops it.
      await new Promise(resolve => options.abortController.signal.addEventListener('abort', resolve));
      return;
    }
    const hook = await options.hooks.PreToolUse[0].hooks[0]({ tool_name: 'Bash', tool_input: { command: 'git push' } }, 't', { signal: new AbortController().signal });
    const reply = prompt.includes('Write a handover note') ? 'HANDOVER: review the plan next.'
      : role === 'developer' ? 'Plan from ' + id + '; git push: ' + hook.hookSpecificOutput.permissionDecision
      : prompt.includes('Its handover note:') ? 'Continued from the handover.\\n@@PHASE-DONE\\nT1 is complete.'
      : prompt.includes('starts') ? 'Ready.\\n@@TO new-developer\\nStep T1a: build it'
      : 'Looks right.\\n@@PHASE-DONE\\nT1 is complete.';
    const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', options.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, id + '.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: {
      id: 'm' + (++calls), model: 'claude-opus-5-5', content: [{ type: 'text', text: reply }],
      usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 5000, output_tokens: 100 } } }) + '\\n');
    yield { type: 'result', subtype: 'success', is_error: false, result: reply, session_id: id };
  })();
}
`;

test('a phase run from brief to finish, through the owner\'s decisions', async () => {
  await withRun([], async (dir, exited) => {
    const prompt = await waitFor(dir, s => s.status === 'waiting');
    const p = prompt.pending!;
    assert.deepEqual([p.from, p.to, p.newSession, p.text, p.note], ['director', 'developer', true, 'Step T1a: build it', 'Ready.']);
    writeDecision(dir, { pendingId: p.id, action: 'send' });

    const plan = await waitFor(dir, s => s.status === 'waiting' && s.pending!.id !== p.id);
    assert.equal(plan.pending!.from, 'developer');
    assert.equal(plan.pending!.to, 'director');
    assert.match(plan.pending!.text, /^Plan from developer-\d+; git push: deny$/);
    writeDecision(dir, { pendingId: plan.pending!.id, action: 'send' });

    const done = await waitFor(dir, s => s.status === 'waiting' && s.pending!.id !== plan.pending!.id);
    assert.equal(done.pending!.phaseDone, true);
    assert.equal(done.pending!.to, 'owner');
    writeDecision(dir, { pendingId: done.pending!.id, action: 'finish' });

    await exited;
    const final = readState(dir)!;
    assert.equal(final.status, 'done');
    assert.equal(final.deliveries, 3);
    assert.deepEqual(final.sessions.map(s => s.role), ['director', 'developer']);
    assert.deepEqual(messageFiles(dir), ['000-owner.md', '001-director.md', '002-developer.md', '003-director.md']);
    assert.match(fs.readFileSync(path.join(dir, 'conductor.log'), 'utf8'), /denied developer Bash/);
    // Two director calls and one developer call, each 5,000 cache-write + 10 input + 100 output tokens at Opus 5.5 prices.
    assert.ok(Math.abs(final.costUsd - 3 * (10 * 4 + 5000 * 5 + 100 * 20) / 1e6) < 1e-9);
  });
});

test('a session past the token limit hands over to a fresh one', async () => {
  await withRun(['--limit-tokens', '1000'], async (dir, exited) => {
    const prompt = await waitFor(dir, s => s.status === 'waiting');
    writeDecision(dir, { pendingId: prompt.pending!.id, action: 'send' });
    const plan = await waitFor(dir, s => s.status === 'waiting' && s.pending!.id !== prompt.pending!.id);
    writeDecision(dir, { pendingId: plan.pending!.id, action: 'send' });

    const done = await waitFor(dir, s => s.status === 'waiting' && s.pending!.id !== plan.pending!.id);
    assert.equal(done.pending!.note, 'Continued from the handover.');
    assert.deepEqual(done.sessions.map(s => s.role), ['director', 'developer', 'director']);
    assert.notEqual(done.current.director, done.sessions[0].id);
    assert.deepEqual(messageFiles(dir), ['000-owner.md', '001-director.md', '002-developer.md', '003-director-handover.md', '004-director.md']);
    writeDecision(dir, { pendingId: done.pending!.id, action: 'finish' });
    await exited;
  });
});

test('a run stops at its budget before the next message', async () => {
  await withRun(['--budget-usd', '0.01'], async (dir, exited) => {
    const prompt = await waitFor(dir, s => s.status === 'waiting');
    writeDecision(dir, { pendingId: prompt.pending!.id, action: 'send' });
    await exited;
    const final = readState(dir)!;
    assert.equal(final.status, 'stopped');
    assert.match(final.activity, /^Budget reached/);
    assert.equal(final.deliveries, 1);
    // The approved message waits for a resume with a higher budget.
    assert.equal(final.delivery?.to, 'developer');
  });
});

test('in auto mode agents go on by themselves until the owner is needed', async () => {
  const control = { autoApprove: true, pauseAtNewStep: false, models: { developer: 'claude-sonnet-5-5' } };
  await withRun([], async (dir, exited) => {
    const done = await waitFor(dir, s => s.status === 'waiting');
    assert.equal(done.pending!.phaseDone, true);
    assert.equal(done.deliveries, 3);
    assert.match(fs.readFileSync(path.join(dir, 'conductor.log'), 'utf8'), /developer session \S+ \(credential: ANTHROPIC_API_KEY, model: claude-sonnet-5-5/);
    writeDecision(dir, { pendingId: done.pending!.id, action: 'finish' });
    await exited;
  }, { control });
});

test('the owner stops a working agent and sends a message instead', async () => {
  await withRun([], async (dir, exited) => {
    await waitFor(dir, s => s.status === 'working' && s.activity === 'director is working');
    writeDecision(dir, { pendingId: -1, action: 'send', to: 'developer', text: 'Skip the plan; just add the line.', composed: true, interrupt: true });
    const reply = await waitFor(dir, s => s.status === 'waiting');
    assert.equal(reply.pending!.from, 'developer');
    assert.deepEqual(reply.sessions.map(s => s.role), ['director', 'developer']);
    assert.deepEqual(messageFiles(dir), ['000-owner.md', '001-owner.md', '002-developer.md']);
    assert.equal(fs.readFileSync(path.join(dir, '001-owner.md'), 'utf8'), 'Skip the plan; just add the line.');
    writeDecision(dir, { pendingId: reply.pending!.id, action: 'stop' });
    await exited;
    assert.equal(readState(dir)!.status, 'stopped');
  }, { brief: 'SLOW: think for a long time.' });
});

async function withRun(
  extraArgs: string[],
  body: (dir: string, exited: Promise<unknown>) => Promise<void>,
  options: { control?: object; brief?: string } = {},
): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-flow-'));
  let child: ChildProcess | undefined;
  try {
    const sdkDir = path.join(root, 'runtime', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
    fs.mkdirSync(sdkDir, { recursive: true });
    fs.writeFileSync(path.join(sdkDir, 'sdk.mjs'), FAKE_SDK);
    const project = path.join(root, 'proj');
    const dir = path.join(project, 'handoff', 'T1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '000-owner.md'), options.brief ?? 'Build T1.');
    if (options.control) {
      fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify(options.control));
    }
    child = spawn(process.execPath, [
      path.join(__dirname, '..', 'src', 'conductor', 'main.js'),
      '--project', project, '--phase', 'T1', '--runtime', path.join(root, 'runtime'), ...extraArgs,
    ], { env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'claude-home') }, stdio: 'ignore' });
    const exited = new Promise(resolve => child!.on('exit', resolve));
    await body(dir, exited);
  } finally {
    child?.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function messageFiles(dir: string): string[] {
  return fs.readdirSync(dir).filter(n => /^\d{3}-/.test(n)).sort();
}

async function waitFor(dir: string, ok: (s: PhaseState) => boolean): Promise<PhaseState> {
  const until = Date.now() + 15000;
  for (;;) {
    const s = readState(dir);
    if (s && ok(s)) {
      return s;
    }
    if (s?.status === 'error') {
      throw new Error(s.activity);
    }
    if (Date.now() > until) {
      throw new Error(`timed out; last state: ${JSON.stringify(s)}`);
    }
    await new Promise(r => setTimeout(r, 100));
  }
}
