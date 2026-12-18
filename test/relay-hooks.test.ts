import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { detect, phaseOf } from '../src/classify';
import { handoverPrompt, postToolUse, preToolUse, relayChat, stop } from '../src/relay/hooks';
import { hookCommands } from '../src/relay/install';
import { DEFAULT_LIMITS, handoverLimits, limitFor } from '../src/relay/limits';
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

test('a director is told to hand over at 150k, a developer and an auditor at 250k', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const state = path.join(dir, 'state');
    const call = (name: string, first: string, size: number) =>
      stop({ session_id: name, transcript_path: transcript(dir, name, first, size) }, DEFAULT_LIMITS, state);
    assert.equal(call('dir', '[Z2 director]\nYou are the director', 149000), undefined);
    assert.equal(call('dir', '[Z2 director]\nYou are the director', 160000), handoverPrompt(true, 160000, 150000, 'director'));
    for (const [name, first] of [['dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a'], ['aud', '[Z2 director → auditor 2] reply-to: x\nAudit 2']]) {
      assert.equal(call(name, first, 240000), undefined, name);
      assert.equal(call(name, first, 260000), handoverPrompt(true, 260000, 250000), name);
    }
    assert.match(handoverPrompt(true, 260000, 250000), /260k tokens, past the 250k limit\. Hand over now/);
    for (const step of [/handoff\/<phase>\/handover-<role>-<n>\.md/, /create_session/, /no model/, /tell every chat you talk to/, /end your turn/,
      /read \.claude\/agent-organizer\/<role>\.md, phase-rules\.md and relay-protocol\.md \(an auditor: auditor\.md and phase-rules\.md\)/]) {
      assert.match(handoverPrompt(true, 260000, 250000), step, 'the notice carries the hand-over steps');
    }
    // The owner opens a director's successor: a chat three creations deep cannot create chats (B2f).
    const director = handoverPrompt(true, 160000, 150000, 'director');
    assert.doesNotMatch(director, /create_session/);
    for (const step of [/handoff\/<phase>\/handover-director-<n>\.md/, /Ask the owner to open your successor/, /"\[<phase> director → owner\]"/,
      /"\[<phase> director → director\] reply-to: <your link>"/, /read \.claude\/agent-organizer\/director\.md, phase-rules\.md and relay-protocol\.md/, /send nothing more/]) {
      assert.match(director, step);
    }
    assert.equal(handoverPrompt(true, 260000, 250000, 'auditor'), handoverPrompt(true, 260000, 250000), 'developers and auditors keep the notice');
    // After a hold block the flag stays set for the rest of the chain (Audit 1, finding 1): the chat is still told, once.
    const held = { session_id: 'dev2', transcript_path: path.join(dir, 'dev.jsonl'), stop_hook_active: true };
    assert.equal(stop(held, DEFAULT_LIMITS, state), handoverPrompt(true, 260000, 250000));
    assert.equal(stop(held, DEFAULT_LIMITS, state), undefined);
    assert.equal(call('owner', 'Install godot', 900000), undefined, "the owner's other chats are left alone");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('past its limit a chat is told again at each further 100k, not in between; back under it, it starts over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const state = path.join(dir, 'state');
    for (const [name, first, limit] of [['dir', '[Z2 director]\nYou are the director', 150000], ['dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', 250000]] as const) {
      const call = (size: number) => stop({ session_id: name, transcript_path: transcript(dir, name, first, size) }, DEFAULT_LIMITS, state);
      assert.match(call(limit + 1000) ?? '', /Hand over now/, name);
      for (const more of [1000, 50000, 99000]) {
        assert.equal(call(limit + more), undefined, `${name} +${more}`);
      }
      assert.match(call(limit + 100000) ?? '', new RegExp(`${(limit + 100000) / 1000}k tokens, past the ${limit / 1000}k limit`), name);
      assert.equal(call(limit + 150000), undefined, name);
      assert.match(call(limit + 200000) ?? '', /Hand over now/, name);
      assert.equal(call(20000), undefined, `${name} summarised`);
      assert.match(call(limit + 1000) ?? '', /Hand over now/, `${name} past it again`);
    }
    // A told-file from before v0.9 is empty: told once, at the limit.
    fs.writeFileSync(path.join(state, 'told-old'), '');
    const old = (size: number) => stop({ session_id: 'old', transcript_path: transcript(dir, 'old', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', size) }, DEFAULT_LIMITS, state);
    assert.equal(old(300000), undefined);
    assert.match(old(360000) ?? '', /Hand over now/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hand-over limits are settings: a changed setting moves the limit, and the hooks carry it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  try {
    const state = path.join(dir, 'state');
    const settings: Record<string, number> = { directorLimitTokens: 120000, limitTokens: 300000, auditorLimitTokens: 200000 };
    const limits = handoverLimits({ get: <T>(key: string, fallback: T) => (settings[key] as T) ?? fallback });
    assert.deepEqual(limits, { director: 120000, developer: 300000, auditor: 200000 });
    assert.deepEqual(handoverLimits({ get: <T>(_key: string, fallback: T) => fallback }), DEFAULT_LIMITS);
    const call = (name: string, first: string, size: number) =>
      stop({ session_id: name, transcript_path: transcript(dir, name, first, size) }, limits, state);
    assert.match(call('dir', '[Z2 director]\nYou are the director', 130000) ?? '', /past the 120k limit/);
    assert.equal(call('dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', 260000), undefined);
    assert.match(call('aud', '[Z2 director → auditor 2] reply-to: x\nAudit 2', 210000) ?? '', /past the 200k limit/);
    assert.match(hookCommands(project, limits).stop, / stop director=120000 developer=300000 auditor=200000$/);
    assert.equal(limitFor(limits, 'auditor'), 200000);
    assert.equal(limitFor(limits, 'other'), 300000, 'a chat outside a role gets the general limit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the package defaults are the hand-over limits the code uses, and the hard cap setting is gone', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).contributes.configuration.properties;
  assert.deepEqual({
    director: settings['agentOrganizer.directorLimitTokens']?.default,
    developer: settings['agentOrganizer.limitTokens']?.default,
    auditor: settings['agentOrganizer.auditorLimitTokens']?.default,
  }, DEFAULT_LIMITS);
  assert.deepEqual(DEFAULT_LIMITS, { director: 150000, developer: 250000, auditor: 250000 });
  assert.equal(settings['agentOrganizer.exemptCapTokens'], undefined);
});

test('only the owner sets the project folders: the setting is application-scoped, so a project\'s .vscode/settings.json cannot widen where chats write', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).contributes.configuration.properties;
  assert.equal(settings['agentOrganizer.projectFolders']?.scope, 'application');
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
      stop({ session_id: name, transcript_path: created(name, first, prompt, size) }, DEFAULT_LIMITS, state);
    for (const [role, first, successor] of [
      ['director', '[Z2 director]\nYou are the director', '[Z2 director → director] reply-to: x'],
      ['developer', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', '[Z2 developer Z2a → developer Z2a] reply-to: x'],
      ['auditor', '[Z2 director → auditor 2] reply-to: x\nAudit 2', '[Z2 auditor 2 → auditor 2] reply-to: x'],
    ]) {
      assert.equal(call(role, first, successor, 260000), undefined, `${role}'s successor`);
      assert.equal(stop({ session_id: role, transcript_path: transcript(dir, role, first, 270000) }, DEFAULT_LIMITS, state), undefined, `${role}: it counts as told`);
    }
    // Audit 4's cap.js: the director's crossing turn created the next step's chat, an auditor or a probe.
    const director = '[Z2 director]\nYou are the director';
    assert.match(call('d1', director, '[Z2 director → developer Z2b] reply-to: x\n\nStep Z2b: ...', 260000) ?? '', /past the 150k limit\. Hand over now/);
    assert.match(call('d3', director, '[Z2 director → auditor 5] reply-to: x', 260000) ?? '', /Hand over now/);
    assert.match(call('d4', director, '[Z1 director → director] reply-to: x', 260000) ?? '', /Hand over now/, "another phase's director");
    // Audit 5, should-fix 1: another step's developer or another auditor is no successor.
    assert.match(call('v2', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', '[Z2 developer Z2b → developer Z2b] reply-to: x', 260000) ?? '', /Hand over now/);
    assert.match(call('a2', '[Z2 director → auditor 2] reply-to: x\nAudit 2', '[Z2 auditor 3 → auditor 3] reply-to: x', 260000) ?? '', /Hand over now/);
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
      // The hook keeps its state in the system temp folder: a test's own, not the one live chats use.
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, TEMP: dir, TMP: dir, TMPDIR: dir },
    });
    const blocked = run({ command: 'git push' });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr.toString(), /no git push/);
    assert.equal(run({ command: 'git status' }).status, 0);
    // A Stop command from before v0.9 (a limit and a cap) gets the default limits, and no cap.
    const stopAt = (size: number, ...args: string[]) => spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'relay', 'hooks.js'), 'stop', ...args], {
      input: JSON.stringify({ session_id: args.join('-'), transcript_path: transcript(dir, 'big', '[Z2 developer] Step Z2a', size), cwd: dir }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, TEMP: dir, TMP: dir, TMPDIR: dir },
    }).stdout.toString();
    assert.match(stopAt(260000, '250000', '500000'), /past the 250k limit/);
    assert.match(stopAt(360000, '250000', '500000'), /360k tokens, past the 250k limit/);
    assert.equal(stopAt(400000, '250000', '500000'), '');
    assert.match(stopAt(510000, '250000', '500000'), /510k tokens, past the 250k limit/, 'no hard cap');
    assert.equal(stopAt(290000, 'director=150000', 'developer=300000', 'auditor=250000'), '');
    assert.match(stopAt(310000, 'director=150000', 'developer=300000', 'auditor=250000'), /past the 300k limit/);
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

test('the hook places chats by both header formats: v0.6.0 (phase only) and with the step code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    const old = transcript(dir, 'old', '[A2 director → developer] reply-to: agent-host-session://ahp-session/5bd640dd-d5e5-43e3-a4f6-ea4ddea0a89b\nYou are the developer of step A2b.');
    const coded = transcript(dir, 'new', '[A2 director → developer A2c] reply-to: agent-host-session://ahp-session/abc\nStep A2c.');
    const auditor = transcript(dir, 'aud', '[A2 director → auditor 2] reply-to: agent-host-session://ahp-session/abc\nAudit 2.');
    const named = transcript(dir, 'named', '[Sandbox director → developer s1] reply-to: x\nBuild it.');
    assert.deepEqual(relayChat(old, state), { role: 'developer', phase: 'A2' });
    assert.deepEqual(relayChat(coded, state), { role: 'developer', phase: 'A2', step: 'A2c' });
    assert.deepEqual(relayChat(auditor, state), { role: 'auditor', phase: 'A2', step: '2' });
    assert.deepEqual(relayChat(named, state), { role: 'developer', phase: 'Sandbox', step: 's1' });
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
    // The stop lives in the scratch folder, agent-organizer/stop-<pid>/Z2 in the temp folder: remove it all.
    fs.rmSync(path.dirname(path.dirname(stopFile(repo, 'Z2'))), { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function readFileSync(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

test('a director on Opus 5.5, on another Claude model or on a GPT model creates chats and subagents naming no model', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hooks-'));
  const state = path.join(dir, 'state');
  try {
    // A GPT model as a Codex chat records it (handoff/B2/codex-probe.md).
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-6.3-astra']) {
      const on = { type: 'assistant', message: { id: `m-${model}`, model, stop_reason: 'tool_use', content: [], usage: { input_tokens: 10, output_tokens: 5 } } };
      const transcript_path = write(dir, model, [user('[Z2 director]\nYou are the director of phase Z2.'), on]);
      const call = (tool_name: string, tool_input: Record<string, unknown>) => preToolUse({ session_id: model, transcript_path, tool_name, tool_input }, project, state);
      const prompt = '[Z2 director → developer Z2a] reply-to: x';
      assert.equal(call('mcp__host__create_session', { prompt }), undefined, `create_session on ${model}`);
      assert.match(call('mcp__host__create_session', { prompt, model }) ?? '', /name no model/, `create_session naming ${model}`);
      assert.equal(call('Agent', { prompt: 'Find x.' }), undefined, `Agent on ${model}`);
      assert.match(call('Agent', { prompt: 'Find x.', model: 'opus' }) ?? '', /name no model/, `Agent naming opus on ${model}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
