import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { detect, phaseOf } from '../src/classify';
import { handoverPrompt, postToolUse, preToolUse, relayChat, stop } from '../src/relay/hooks';
import { writeExempt } from '../src/relay/exempt';
import { stopFile, writeStop } from '../src/relay/phase';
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

    assert.equal(stop(input(big, 'big'), 250000, project, state), handoverPrompt(true, 260000, 250000));
    assert.match(handoverPrompt(true, 260000, 250000), /260k tokens, past the 250k limit\. Hand over now/);
    for (const step of [/handoff\/<phase>\/handover-<role>-<n>\.md/, /create_session/, /no model/, /tell every chat you talk to/, /end your turn/,
      /read \.claude\/agent-organizer\/<role>\.md, phase-rules\.md and relay-protocol\.md \(an auditor: auditor\.md and phase-rules\.md\)/]) {
      assert.match(handoverPrompt(true, 260000, 250000), step, 'the notice carries the hand-over steps');
    }
    assert.equal(stop(input(big, 'big'), 250000, project, state), undefined);
    assert.equal(stop({ ...input(big, 'big2'), stop_hook_active: true }, 250000, project, state), undefined);
    assert.equal(stop(input(small, 'small'), 250000, project, state), undefined);
    assert.equal(stop(input(owner, 'owner'), 250000, project, state), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('past the hard cap a chat hands over, exempt or not, told once; then only a hand-over goes through', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const proj = path.join(dir, path.basename(dir));
  try {
    const state = path.join(dir, 'state');
    const call = (session: string, size: number) =>
      stop({ session_id: session, transcript_path: transcript(dir, session, '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', size) }, 250000, proj, state, 500000);
    writeExempt(proj, 'Z2', { dev: { since: 0, title: 'Z2 dev', step: 4 } });
    assert.equal(call('dev', 490000), undefined, 'exempt, under the cap');
    assert.equal(call('dev', 510000), handoverPrompt(true, 510000, 500000, true));
    assert.match(handoverPrompt(true, 510000, 500000, true), /510k tokens, past the 500k hard cap, which holds with a context exemption too\. Hand over now/);
    assert.equal(call('dev', 520000), undefined, 'told once');
    // Told at the limit, and again at the cap.
    assert.match(call('plain', 260000) ?? '', /past the 250k limit/);
    assert.match(call('plain', 510000) ?? '', /past the 500k hard cap/);

    const pre = (tool_name: string, tool_input: Record<string, unknown> = {}) =>
      preToolUse({ session_id: 'dev', transcript_path: path.join(dir, 'dev.jsonl'), tool_name, tool_input }, proj, state);
    assert.match(pre('Bash', { command: 'npm test' }) ?? '', /past the hard cap .* must hand over/);
    assert.match(pre('Edit', { file_path: path.join(proj, 'src', 'a.ts') }) ?? '', /must hand over/);
    for (const [tool, input] of [['Write', { file_path: path.join(proj, 'handoff', 'Z2', 'handover-developer-1.md') }], ['Read', {}], ['ToolSearch', {}],
      ['mcp__host__get_current_session', {}], ['mcp__host__create_session', { prompt: '[Z2 developer Z2a → developer Z2a] reply-to: x' }], ['mcp__host__send_message', { message: 'x' }]] as const) {
      assert.equal(pre(tool, input), undefined, tool);
    }
    assert.equal(preToolUse({ session_id: 'other', transcript_path: path.join(dir, 'dev.jsonl'), tool_name: 'Bash', tool_input: { command: 'ls' } }, proj, state), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), 'agent-organizer', path.basename(dir)), { recursive: true, force: true });
  }
});

test('only a turn that created its own successor is not told to hand over; any other chat it created does not count', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const state = path.join(dir, 'state');
    const at = (s: number) => ({ timestamp: new Date(Date.UTC(2026, 11, 11, 12, 0, s)).toISOString() });
    const created = (name: string, first: string, prompt: string, size: number) => write(dir, name, [
      { ...at(0), ...user(first) },
      { ...at(2), type: 'assistant', message: { id: 'm1', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'mcp__host__create_session', input: { prompt } }] } },
      { ...at(3), ...user([{ type: 'tool_result', tool_use_id: 't1', content: '{}' }]) },
      { ...at(4), ...reply('Done.', size) },
    ]);
    const call = (name: string, first: string, prompt: string, size: number) =>
      stop({ session_id: name, transcript_path: created(name, first, prompt, size) }, 250000, project, state, 500000);
    for (const [role, first, successor] of [
      ['director', '[Z2 director]\nYou are the director', '[Z2 director → director] reply-to: x'],
      ['developer', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', '[Z2 developer Z2a → developer Z2a] reply-to: x'],
      ['auditor', '[Z2 director → auditor 2] reply-to: x\nAudit 2', '[Z2 auditor 2 → auditor 2] reply-to: x'],
    ]) {
      assert.equal(call(role, first, successor, 510000), undefined, `${role}'s successor`);
      assert.match(preToolUse({ session_id: role, transcript_path: path.join(dir, `${role}.jsonl`), tool_name: 'Bash', tool_input: {} }, project, state) ?? '', /must hand over/, `${role}: it counts as told`);
    }
    // Audit 4's cap.js: the director's crossing turn created the next step's chat, an auditor or a probe.
    const director = '[Z2 director]\nYou are the director';
    assert.match(call('d1', director, '[Z2 director → developer Z2b] reply-to: x\n\nStep Z2b: ...', 260000) ?? '', /past the 250k limit\. Hand over now/);
    assert.match(call('d2', director, '[Z2 director → developer Z2c] reply-to: x\n\nStep Z2c', 510000) ?? '', /past the 500k hard cap/);
    assert.match(call('d3', director, '[Z2 director → auditor 5] reply-to: x', 260000) ?? '', /Hand over now/);
    assert.match(call('d4', director, '[Z1 director → director] reply-to: x', 260000) ?? '', /Hand over now/, "another phase's director");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hard cap lifts once the chat is back under it at the end of a turn, and past it again the chat is told again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const state = path.join(dir, 'state');
    const call = (size: number) => stop({ session_id: 'd', transcript_path: transcript(dir, 'd', '[Z2 director]\nYou are the director', size) }, 250000, project, state, 500000);
    const bash = () => preToolUse({ session_id: 'd', transcript_path: path.join(dir, 'd.jsonl'), tool_name: 'Bash', tool_input: { command: 'ls' } }, project, state);
    assert.match(call(510000) ?? '', /past the 500k hard cap/);
    assert.match(bash() ?? '', /must hand over/);
    assert.equal(call(20000), undefined, 'summarised: under the limit, nothing to tell');
    assert.equal(bash(), undefined, 'the block lifted');
    assert.match(call(505000) ?? '', /past the 500k hard cap/, 'told again');
    assert.match(bash() ?? '', /must hand over/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an exempt chat is not told to hand over, and a message to the director without its statement is blocked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const proj = path.join(dir, path.basename(dir));
  try {
    const state = path.join(dir, 'state');
    const file = transcript(dir, 'dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', 300000);
    const call = () => stop({ session_id: 'dev', transcript_path: file }, 250000, proj, state);
    // Not exempt: told once, as before.
    assert.match(call() ?? '', /Hand over now/);
    const send = (message: string, tool_name = 'mcp__host__send_message') =>
      preToolUse({ session_id: 'dev', transcript_path: file, tool_name, tool_input: { session: 'x', message } }, proj, state);
    const report = '[Z2 developer Z2a → director] reply-to: y\nReport.';
    assert.equal(send(report), undefined, 'not exempt: no statement asked');
    writeExempt(proj, 'Z2', { dev: { since: 0, title: 'Z2 dev', step: 3 } });
    assert.equal(call(), undefined);
    assert.match(send(report) ?? '', /holds a context exemption.*"Context exemption: still needed" or "Context exemption: can hand over".*send it again/s);
    assert.match(send(report, 'send_message') ?? '', /holds a context exemption/);
    assert.equal(send(`${report}\nContext exemption: still needed`), undefined);
    assert.equal(send(`${report}\nContext exemption: can hand over`), undefined);
    assert.equal(send('[Z2 developer Z2a → auditor 1] reply-to: y\nA question.'), undefined, 'only messages to the director');
    // Ended: told to hand over again.
    writeExempt(proj, 'Z2', {});
    assert.match(call() ?? '', /Hand over now/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), 'agent-organizer', path.basename(dir)), { recursive: true, force: true });
  }
});

test('the director, and the exempt chat itself, are told its size once per new 100k step', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const proj = path.join(dir, path.basename(dir));
  try {
    const state = path.join(dir, 'state');
    const director = transcript(dir, 'dir', '[Z2 director]\nYou are the director.');
    const developer = transcript(dir, 'dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a');
    const other = transcript(dir, 'other', '[Z2 director → developer Z2b] reply-to: x\nStep Z2b');
    // A tool the hook matcher names: the notice only ever follows one of those.
    const post = (file: string, session: string) => postToolUse({ session_id: session, transcript_path: file, tool_name: 'mcp__host__send_message' }, proj, state);
    writeExempt(proj, 'Z2', { dev: { since: 0, title: 'Z2 developer: Z2a', step: 6 } });
    assert.match(post(director, 'dir') ?? '', /Z2 developer: Z2a holds a context exemption and is past 600k tokens/);
    assert.equal(post(director, 'dir'), undefined);
    assert.match(post(developer, 'dev') ?? '', /This chat holds a context exemption and is past 600k tokens/);
    assert.equal(post(developer, 'dev'), undefined);
    assert.equal(post(other, 'other'), undefined);
    writeExempt(proj, 'Z2', { dev: { since: 0, title: 'Z2 developer: Z2a', step: 7 } });
    assert.match(post(director, 'dir') ?? '', /past 700k/);
    assert.match(post(developer, 'dev') ?? '', /past 700k/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), 'agent-organizer', path.basename(dir)), { recursive: true, force: true });
  }
});

test('the hook script blocks with exit code 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const file = transcript(dir, 'dir', '[Z2 auditor] Audit phase Z2.');
    const run = (tool_input: Record<string, unknown>) => spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'relay', 'hooks.js'), 'pre'], {
      input: JSON.stringify({ session_id: 's', transcript_path: file, cwd: dir, tool_name: 'Bash', tool_input }),
      // The hook keeps its state in the system temp folder: a test's own, not the one live chats use.
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, TEMP: dir, TMP: dir, TMPDIR: dir },
    });
    const blocked = run({ command: 'git push' });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr.toString(), /no git push/);
    assert.equal(run({ command: 'git status' }).status, 0);
    // A Stop command from before the cap (limit only) gets the 500k cap.
    const big = transcript(dir, 'big', '[Z2 developer] Step Z2a', 510000);
    const stopped = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'relay', 'hooks.js'), 'stop', '250000'], {
      input: JSON.stringify({ session_id: 'big', transcript_path: big, cwd: dir }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, TEMP: dir, TMP: dir, TMPDIR: dir },
    });
    assert.match(stopped.stdout.toString(), /past the 500k hard cap/);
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


test('the hook places chats by both header formats: v0.6.0 (phase only) and with the step code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const old = transcript(dir, 'old', '[A2 director → developer] reply-to: agent-host-session://ahp-session/5bd640dd-d5e5-43e3-a4f6-ea4ddea0a89b\nYou are the developer of step A2b.');
    const coded = transcript(dir, 'new', '[A2 director → developer A2c] reply-to: agent-host-session://ahp-session/abc\nStep A2c.');
    const auditor = transcript(dir, 'aud', '[A2 director → auditor 2] reply-to: agent-host-session://ahp-session/abc\nAudit 2.');
    const named = transcript(dir, 'named', '[Sandbox director → developer s1] reply-to: x\nBuild it.');
    assert.deepEqual(relayChat(old, state), { role: 'developer', phase: 'A2' });
    assert.deepEqual(relayChat(coded, state), { role: 'developer', phase: 'A2' });
    assert.deepEqual(relayChat(auditor, state), { role: 'auditor', phase: 'A2' });
    assert.deepEqual(relayChat(named, state), { role: 'developer', phase: 'Sandbox' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stopped relay: the director may not message or create chats, and each chat is told once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  const repo = path.join(dir, `stop-${process.pid}`);
  try {
    fs.mkdirSync(repo);
    const director = transcript(dir, 'dir', '[Z2 director]\nYou are the director of phase Z2.');
    const developer = transcript(dir, 'dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a');
    const call = (file: string, session: string, tool_name: string) => {
      const input = { session_id: session, transcript_path: file, tool_name, tool_input: { session: 'x', message: 'y' }, tool_use_id: `${session}-${tool_name}` };
      return { pre: preToolUse(input, repo, state), post: postToolUse(input, repo, state) };
    };
    assert.deepEqual(call(director, 'd', 'mcp__host__send_message'), { pre: undefined, post: undefined });

    writeStop(repo, 'Z2', { step: 'Z2a', reason: 'Step Z2a has run 3h 1m of active time, past its 3-hour cap.' });
    assert.match(readFileSync(stopFile(repo, 'Z2')), /Z2a/);
    const send = call(director, 'd', 'mcp__host__send_message');
    assert.match(send.pre ?? '', /^Blocked by the Agent Organizer: Step Z2a has run 3h 1m .* The relay is stopped for the owner/);
    assert.match(send.post ?? '', /The relay is stopped for the owner\. Stop for the owner/);
    assert.match(send.post ?? '', /^Agent Organizer notice, not a failed call/, 'a notice Claude Code may label an error says it is none');
    assert.match(call(director, 'd', 'mcp__host__create_session').pre ?? '', /relay is stopped/);
    assert.equal(call(director, 'd', 'Bash').post, undefined, 'told once');
    const dev = call(developer, 'v', 'mcp__host__send_message');
    assert.equal(dev.pre, undefined, 'the developer still reports to the director');
    assert.match(dev.post ?? '', /report where you are to the director/);
    assert.equal(call(developer, 'v', 'Edit').post, undefined, 'told once');

    // The extension keeps the first reason while the same step stays stopped; Resume removes the file.
    writeStop(repo, 'Z2', { step: 'Z2a', reason: 'Step Z2a has run 3h 9m of active time, past its 3-hour cap.' });
    assert.match(readFileSync(stopFile(repo, 'Z2')), /3h 1m/);
    writeStop(repo, 'Z2', undefined);
    assert.equal(fs.existsSync(stopFile(repo, 'Z2')), false);
    assert.equal(call(director, 'd', 'mcp__host__send_message').pre, undefined);
  } finally {
    writeStop(repo, 'Z2', undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function readFileSync(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

test('a chat creates chats only while its last reply ran on Opus 5.5, read from its transcript', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const on = (model: string) => ({ type: 'assistant', message: { id: `m-${model}`, model, stop_reason: 'tool_use', content: [], usage: { input_tokens: 10, output_tokens: 5 } } });
    const first = user('[Z2 director]\nYou are the director of phase Z2.');
    const create = (name: string, rows: object[]) => preToolUse({ session_id: name, transcript_path: write(dir, name, [first, ...rows]),
      tool_name: 'mcp__host__create_session', tool_input: { prompt: '[Z2 director → developer Z2a] reply-to: x' } }, project, state);
    // Claude Code saves a call only after its hook, so the check reads the previous call: right after a switch the
    // first try is blocked and told to try once more, and the retry reads the switched call.
    assert.match(create('fable', [on('claude-opus-5-5'), on('claude-fable-5')]) ?? '', /runs on claude-fable-5.*create the chat again once/);
    assert.equal(create('opus', [on('claude-fable-5'), on('claude-opus-5-5'), on('<synthetic>')]), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
