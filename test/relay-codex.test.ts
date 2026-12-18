import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { postToolUse, preToolUse, relayChat, stop } from '../src/relay/hooks';
import { DEFAULT_LIMITS } from '../src/relay/limits';
import { writeStop } from '../src/relay/phase';

/**
 * The relay's hooks in a Codex chat, from the inputs Codex gives a hook (measured, B2e2):
 * the shell and apply_patch arrive as Bash, the agent host's tools by bare name, and
 * transcript_path is the chat's rollout.
 */

const at = '2026-12-18T19:00:00.000Z';
const row = (type: string, payload: object) => ({ timestamp: at, type, payload });

/** A Codex rollout: its first prompt, then replies of the given texts, each call at the given context. */
function rollout(dir: string, id: string, cwd: string, prompt: string, replies: string[] = ['ok'], contextTokens = 1000): string {
  const file = path.join(dir, `rollout-2026-12-18T13-00-00-${id}.jsonl`);
  const rows = [
    row('session_meta', { id, cwd, originator: 'vscode_agent_host', source: 'vscode' }),
    row('event_msg', { type: 'task_started', turn_id: 't1' }),
    row('event_msg', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: prompt }] } }),
    row('turn_context', { model: 'gpt-6.3-astra' }),
    ...replies.flatMap((text, i) => [
      row('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }),
      row('token_usage_record', { thread_id: id, response_id: `r${i}`, usage: { input_tokens: contextTokens, cached_input_tokens: contextTokens - 10, output_tokens: 5 } }),
    ]),
  ];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return file;
}

const patch = (file: string) => ({ command: `apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\nPATCH` });

test("a Codex chat's relay tag is read from its rollout: its first prompt, or the line it checks in with", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-codex-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const developer = rollout(dir, 'a1', dir, '[Z2 director → developer Z2a] reply-to: agent-host-session://ahp-session/abc\nStep Z2a');
    assert.deepEqual(relayChat(developer, state, true), { role: 'developer', phase: 'Z2', step: 'Z2a' });
    const director = rollout(dir, 'a2', dir, 'You lead the next phase.', ['Which phase?', '[Z2 director]\nPhase Z2 it is.']);
    assert.deepEqual(relayChat(director, state, true), { role: 'director', phase: 'Z2' });
    assert.equal(relayChat(rollout(dir, 'a3', dir, 'Fix the build.'), state, true), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the relay's rules hold for a Codex chat", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-codex-hooks-'));
  const state = path.join(dir, 'state');
  const project = path.join(dir, 'game');
  const developer = rollout(dir, 'b1', project, '[Z2 director → developer Z2a] reply-to: agent-host-session://ahp-session/abc\nStep Z2a');
  const director = rollout(dir, 'b2', project, '[Z2 director]\nYou are the director of phase Z2.');
  const call = (file: string, tool_name: string, tool_input: Record<string, unknown>) =>
    preToolUse({ session_id: path.basename(file), transcript_path: file, cwd: project, tool_name, tool_input, codex: true }, project, state);
  try {
    assert.match(call(developer, 'Bash', { command: 'git push origin main' }) ?? '', /no git push/);
    assert.equal(call(developer, 'Bash', { command: 'git status' }), undefined);
    assert.match(call(developer, 'create_session', { relationship: 'independent', model: 'gpt-6.3-astra', workspace: '/elsewhere', prompt: 'x' }) ?? '', /name no model/);
    assert.match(call(developer, 'create_session', { relationship: 'independent', workspace: project, prompt: 'Help me.' }) ?? '', /a developer creates a chat only/);
    assert.equal(call(developer, 'create_session', { relationship: 'independent', workspace: project, prompt: '[Z2 developer Z2a → developer Z2a] reply-to: x' }), undefined);
    assert.equal(call(developer, 'Bash', patch('src/a.ts')), undefined);
    assert.match(call(developer, 'Bash', patch('.codex/hooks.json')) ?? '', /no role writes/);
    assert.match(call(director, 'Bash', patch('src/a.ts')) ?? '', /changes nothing in the project/);
    // A Codex chat has no Claude memory folder: beside its rollout is no place to write.
    assert.match(call(developer, 'Bash', patch(path.join(dir, 'memory', 'note.md'))) ?? '', /outside the project/);

    writeStop(project, 'Z2', { step: 'Z2a', reason: 'Step Z2a has run 3h 1m of active time, past its 3-hour cap.' });
    assert.match(call(director, 'send_message', { session: 'x', message: 'go on' }) ?? '', /The relay is stopped for the owner/);
    assert.match(call(director, 'create_session', { relationship: 'independent', prompt: 'x' }) ?? '', /The relay is stopped for the owner/);
    assert.match(postToolUse({ session_id: 'b2', transcript_path: director, tool_name: 'Bash', codex: true }, project, state) ?? '', /stopped for the owner/);
  } finally {
    writeStop(project, 'Z2', undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Codex chat past its limit is told to hand over at the end of its turn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-codex-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const at = (size: number, id: string) => {
      const file = rollout(dir, id, dir, '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', ['ok'], size);
      return stop({ session_id: id, transcript_path: file, codex: true }, DEFAULT_LIMITS, state);
    };
    assert.equal(at(DEFAULT_LIMITS.developer - 1000, 'c1'), undefined);
    assert.match(at(DEFAULT_LIMITS.developer + 10000, 'c2') ?? '', /past the \d+k limit\. Hand over now/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the hook script answers a Codex chat in Codex's form: JSON to deny, context after a call, a block at its stop", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-codex-hooks-'));
  const project = path.join(dir, 'game');
  const sub = path.join(project, 'src');
  fs.mkdirSync(sub, { recursive: true });
  // The hook keeps its state in the system temp folder: a test's own, not the one live chats use.
  const env = { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir, CLAUDE_PROJECT_DIR: '' };
  const run = (mode: string[], input: object) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'relay', 'hooks.js'), ...mode], { input: JSON.stringify(input), env });
    return { status: r.status, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  try {
    const director = rollout(dir, 'd1', project, '[Z2 director]\nYou are the director of phase Z2.');
    // exec_command's workdir shows as the hook's cwd (measured): the project comes from the rollout.
    const input = { session_id: 'd1', transcript_path: director, cwd: sub, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'c1' };

    // Exit 2 lets the call through in Codex on Windows (measured): the deny goes on stdout, exit 0.
    const push = run(['pre', 'codex'], { ...input, tool_input: { command: 'git push' } });
    assert.equal(push.status, 0);
    const deny = JSON.parse(push.out).hookSpecificOutput;
    assert.equal(deny.hookEventName, 'PreToolUse');
    assert.equal(deny.permissionDecision, 'deny');
    assert.match(deny.permissionDecisionReason, /no git push/);
    assert.deepEqual(run(['pre', 'codex'], { ...input, tool_input: { command: 'git status' } }), { status: 0, out: '', err: '' });
    assert.match(JSON.parse(run(['pre', 'codex'], { ...input, tool_input: patch('a.ts') }).out).hookSpecificOutput.permissionDecisionReason, /changes nothing in the project/);

    const stopped = path.join(dir, 'agent-organizer', 'game', 'Z2', 'relay-stop.json');
    fs.mkdirSync(path.dirname(stopped), { recursive: true });
    fs.writeFileSync(stopped, JSON.stringify({ step: 'Z2a', reason: 'Step Z2a is past its cap.' }));
    assert.match(JSON.parse(run(['pre', 'codex'], { ...input, tool_name: 'send_message', tool_input: { session: 'x' } }).out).hookSpecificOutput.permissionDecisionReason, /stopped for the owner/);
    // A block after a call would replace the call's output (measured): the notice is added context.
    const post = JSON.parse(run(['post', 'codex'], { ...input, hook_event_name: 'PostToolUse', tool_input: { command: 'ls' } }).out);
    assert.equal(post.decision, undefined);
    assert.equal(post.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.match(post.hookSpecificOutput.additionalContext, /The relay is stopped for the owner/);

    const big = rollout(dir, 'd2', project, '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', ['ok'], 400000);
    const end = JSON.parse(run(['stop', 'codex', 'developer=250000'], { session_id: 'd2', transcript_path: big, cwd: project, hook_event_name: 'Stop', stop_hook_active: false }).out);
    assert.equal(end.decision, 'block');
    assert.match(end.reason, /400k tokens, past the 250k limit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a Codex chat's hooks use the organizer's temp folder, not the one VS Code gives Codex", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-codex-hooks-'));
  const real = path.join(dir, 'real');
  const sandbox = path.join(dir, 'vscode-agent-codex-sandbox-x');
  const project = path.join(dir, 'game');
  fs.mkdirSync(path.join(project, '.claude', 'agent-organizer', 'lib'), { recursive: true });
  fs.mkdirSync(sandbox);
  // The extension records its own temp folder; VS Code runs Codex and its hooks with TEMP set to a fresh sandbox (measured, B2i).
  fs.writeFileSync(path.join(project, '.claude', 'agent-organizer', 'lib', 'temp.json'), JSON.stringify(real));
  const env = { ...process.env, TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox, CLAUDE_PROJECT_DIR: '' };
  const pre = (input: object) => JSON.parse(spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'relay', 'hooks.js'), 'pre', 'codex'], { input: JSON.stringify(input), env }).stdout.toString() || '{}').hookSpecificOutput;
  try {
    const director = rollout(dir, 'e1', project, '[Z2 director]\nYou are the director of phase Z2.');
    const input = { session_id: 'e1', transcript_path: director, cwd: project, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'c1' };
    const scratch = path.join(real, 'agent-organizer', 'game', 'Z2');
    fs.mkdirSync(scratch, { recursive: true });
    fs.writeFileSync(path.join(scratch, 'relay-stop.json'), JSON.stringify({ step: 'Z2a', reason: 'Step Z2a is past its cap.' }));
    assert.match(pre({ ...input, tool_name: 'send_message', tool_input: { session: 'x' } })?.permissionDecisionReason ?? '', /stopped for the owner/);
    assert.equal(pre({ ...input, tool_input: patch(path.join(scratch, 'probe.txt')) }), undefined);
    assert.match(pre({ ...input, tool_input: patch(path.join(sandbox, 'agent-organizer', 'game', 'Z2', 'probe.txt')) })?.permissionDecisionReason ?? '', /write only under/);
    assert.ok(fs.readdirSync(path.join(real, 'agent-organizer', 'hooks')).length > 0, "the hook's state is in the organizer's temp folder");
    assert.ok(!fs.existsSync(path.join(sandbox, 'agent-organizer')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
