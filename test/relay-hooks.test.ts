import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { detect, phaseOf } from '../src/classify';
import { handoverPrompt, postToolUse, preToolUse, relayChat, stop } from '../src/relay/hooks';
import { readCharter } from '../src/relay/view';

const project = path.resolve('/work/game');

const user = (content: unknown) => ({ type: 'user', message: { role: 'user', content } });
const reply = (text: string, contextTokens = 1000) => ({
  type: 'assistant',
  message: { id: `m${Math.random()}`, model: 'claude-opus-5-5', stop_reason: 'end_turn', content: text ? [{ type: 'text', text }] : [], usage: { input_tokens: 10, cache_read_input_tokens: contextTokens - 10, output_tokens: 5 } },
});

function transcript(dir: string, name: string, firstPrompt: unknown, contextTokens = 1000): string {
  return write(dir, name, [user(firstPrompt), reply('', contextTokens)]);
}

function write(dir: string, name: string, rows: object[]): string {
  const file = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return file;
}

test('the hard rules apply to relay chats only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const director = transcript(dir, 'dir', '[Z2 director]\nYou are the director of phase Z2.');
    const developer = transcript(dir, 'dev', [{ type: 'text', text: '[Z2 director → developer] reply-to: agent-host-session://ahp-session/abc\nStep Z2a' }]);
    const owner = transcript(dir, 'own', 'You are the director/advisor for ZombieRTS2.');
    const call = (file: string, tool_name: string, tool_input: Record<string, unknown>) =>
      preToolUse({ session_id: 's', transcript_path: file, tool_name, tool_input }, project, state);

    assert.deepEqual(relayChat(developer, state), { role: 'developer', phase: 'Z2' });
    assert.equal(relayChat(owner, state), undefined);

    assert.match(call(director, 'Edit', { file_path: 'docs/plan.md' }) ?? '', /the director changes nothing in the project/);
    assert.equal(call(director, 'Write', { file_path: path.join(project, 'handoff', 'Z2', 'charter.md') }), undefined);
    assert.match(call(director, 'Bash', { command: 'git push origin main' }) ?? '', /no git push/);
    assert.equal(call(developer, 'Edit', { file_path: 'src/sim/Zombies.cs' }), undefined);
    assert.match(call(developer, 'Bash', { command: 'git rebase main' }) ?? '', /no git rebase/);
    // The owner's own chats are not relay chats.
    assert.equal(call(owner, 'Bash', { command: 'git push' }), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a director started without a tag joins its phase when it checks in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const file = write(dir, 'dir', [user('You are the director of the next phase of this project.'), reply('Which phase are we planning? I suggest Z2.')]);
    assert.equal(relayChat(file, state), undefined);
    // Only the lines added since the last run are read.
    fs.appendFileSync(file, [user('Z2, yes.'), reply('[Z2 director]\nPhase Z2 it is. Reading the plan now.')].map(r => JSON.stringify(r)).join('\n') + '\n');
    assert.deepEqual(relayChat(file, state), { role: 'director', phase: 'Z2' });
    assert.match(preToolUse({ session_id: 's', transcript_path: file, tool_name: 'Write', tool_input: { file_path: 'src/a.cs' } }, project, state) ?? '', /changes nothing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a relay chat past the limit is told once to hand over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const state = path.join(dir, 'state');
    const big = transcript(dir, 'big', '[Z2 developer] Step Z2a', 260000);
    const small = transcript(dir, 'small', '[Z2 developer] Step Z2b', 90000);
    const owner = transcript(dir, 'owner', 'Install godot', 260000);
    const input = (file: string, session: string) => ({ session_id: session, transcript_path: file });

    assert.equal(stop(input(big, 'big'), 250000, state), handoverPrompt(true, 260000, 250000));
    assert.match(handoverPrompt(true, 260000, 250000), /260k tokens, past the 250k limit\. Hand over now/);
    assert.equal(stop(input(big, 'big'), 250000, state), undefined);
    assert.equal(stop({ ...input(big, 'big2'), stop_hook_active: true }, 250000, state), undefined);
    assert.equal(stop(input(small, 'small'), 250000, state), undefined);
    assert.equal(stop(input(owner, 'owner'), 250000, state), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hook script blocks with exit code 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const file = transcript(dir, 'dir', '[Z2 auditor] Audit phase Z2.');
    const run = (tool_input: Record<string, unknown>) => spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'relay', 'hooks.js'), 'pre'], {
      input: JSON.stringify({ session_id: 's', transcript_path: file, cwd: dir, tool_name: 'Bash', tool_input }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    });
    const blocked = run({ command: 'git push' });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr.toString(), /no git push/);
    assert.equal(run({ command: 'git status' }).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hook, board and charter agree on the phase folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    for (const name of ['Z2', 'Z2b', 'U1c-fix', 'Phase-T0', 'UI polish', '2026-Q1', 'ui-pass']) {
      const file = transcript(dir, name.replace(/\W/g, '_'), `[${name} director → developer] reply-to: x\nStep`);
      const charter = readCharter(project, phaseOf(detect(`[${name} director → developer]`).step!)).file;
      const write = (file_path: string) => preToolUse({ session_id: 's', transcript_path: file, tool_name: 'Write', tool_input: { file_path } }, project, path.join(dir, 'state'));
      assert.equal(write(charter), undefined, `${name}: ${charter}`);
      assert.ok(write('handoff/Q9/charter.md'), name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a shell call that changes the project or the organizer is reported to the chat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const repo = path.join(dir, 'repo');
  const state = path.join(dir, 'state');
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd: repo });
  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.claude'));
    for (const f of ['src/a.ts', 'src/b.ts', '.claude/settings.local.json']) {
      fs.writeFileSync(path.join(repo, f), 'one\n');
    }
    git('init', '-q');
    git('add', 'src');
    git('commit', '-qm', 'init');
    fs.writeFileSync(path.join(repo, 'src/b.ts'), 'already changed by the developer\n');
    const director = transcript(dir, 'dir', '[Z2 director]\nYou are the director of phase Z2.');
    const developer = transcript(dir, 'dev', '[Z2 director → developer] reply-to: x\nStep Z2a');
    let n = 0;
    const shell = (file: string, run: () => void) => {
      const input = { session_id: 's', transcript_path: file, tool_name: 'Bash', tool_input: { command: 'x' }, tool_use_id: `t${n++}` };
      assert.equal(preToolUse(input, repo, state), undefined);
      run();
      return postToolUse(input, repo, state);
    };
    const edit = (f: string, text: string) => () => fs.writeFileSync(path.join(repo, f), text);

    assert.match(shell(director, edit('src/a.ts', 'two\n')) ?? '', /src\/a\.ts[\s\S]*if your call did not, ignore this/);
    assert.match(shell(director, edit('src/b.ts', 'a longer change on top\n')) ?? '', /src\/b\.ts/);
    assert.equal(shell(director, () => fs.mkdirSync(path.join(repo, 'handoff', 'Z2'), { recursive: true })), undefined);
    assert.equal(shell(director, edit('handoff/Z2/charter.md', 'x')), undefined);
    assert.equal(shell(director, () => undefined), undefined);
    // The developer changes the project; only the organizer's own files are reported.
    assert.equal(shell(developer, edit('src/a.ts', 'three\n')), undefined);
    assert.match(shell(developer, edit('.claude/settings.local.json', '{}')) ?? '', /\.claude\/settings\.local\.json/);
    assert.deepEqual(fs.readdirSync(state).filter(f => f.startsWith('snap-')), [], 'each snapshot is removed after its call');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshots whose call never reports back do not pile up', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const file = transcript(dir, 'dev', '[Z2 developer] Step Z2a');
    for (let i = 0; i < 40; i++) {
      preToolUse({ session_id: 's', transcript_path: file, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: `t${i}` }, dir, state);
    }
    const left = fs.readdirSync(state).filter(f => f.startsWith('snap-'));
    assert.ok(left.length <= 20, `${left.length} snapshots left`);
    assert.ok(left.includes('snap-t39.json'), 'the newest is kept');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

