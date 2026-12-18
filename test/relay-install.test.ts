import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { hookCommands, hookHealth, hookLibrary, ruleConflicts, templateChanges, withHooks, writeChanges, writeProjectLists } from '../src/relay/install';
import { DEFAULT_LIMITS } from '../src/relay/limits';

const root = path.join(__dirname, '..', '..');

test('templates go in once, and edited copies are noticed', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  try {
    const first = templateChanges(path.join(root, 'templates'), project);
    assert.ok(first.every(c => c.state === 'new'));

    assert.ok(first.some(c => c.file === '.claude/agent-organizer/phase-rules.md'));
    writeChanges(project, first);
    fs.appendFileSync(path.join(project, '.claude/agent-organizer/director.md'), '\nMy note.\n');
    const again = templateChanges(path.join(root, 'templates'), project);
    assert.deepEqual(again.filter(c => c.state !== 'same').map(c => [c.file, c.state]), [['.claude/agent-organizer/director.md', 'changed']]);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

/** The copied hooks keep their state in the test's folder, not the one live chats use. */
function useTemp(project: string, folder: string): void {
  fs.writeFileSync(path.join(project, '.claude/agent-organizer/lib/temp.json'), JSON.stringify(folder));
}

test('the copied hook script runs on its own inside the project', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  try {
    const lib = hookLibrary(path.join(root, 'out', 'src'), project);
    const files = lib.map(c => c.file);
    assert.ok(files.includes('.claude/agent-organizer/lib/relay/hooks.js'));
    assert.ok(files.includes('.claude/agent-organizer/lib/relay/guard.js'));
    assert.equal(JSON.parse(lib.find(c => c.file === '.claude/agent-organizer/lib/temp.json')!.content), os.tmpdir(), "the extension's temp folder, for a Codex chat's hooks");
    assert.ok(!files.some(f => f.includes('panel') || f.includes('extension')), 'nothing that needs VS Code');
    writeChanges(project, lib);
    useTemp(project, project);

    const transcript = path.join(project, 't.jsonl');
    fs.writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: '[T1 director → developer] reply-to: x\nStep T1a' } }) + '\n');
    const script = hookCommands(project, DEFAULT_LIMITS).pre.match(/"([^"]+)"/)![1];
    const run = spawnSync(process.execPath, [script, 'pre'], {
      input: JSON.stringify({ session_id: 's', transcript_path: transcript, tool_name: 'Bash', tool_input: { command: 'git merge z2' } }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    });
    assert.equal(run.status, 2, run.stderr.toString());
    assert.ok(fs.existsSync(path.join(project, 'agent-organizer', 'hooks')), 'the hook state stays in the test folder');
    assert.match(run.stderr.toString(), /no git merge/);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test("the copied hooks let a relay chat write in the owner's other project folders, and only there", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  const project = path.join(dir, 'tools');
  const game = path.join(dir, 'game');
  try {
    writeChanges(project, hookLibrary(path.join(root, 'out', 'src'), project, [project, game]));
    useTemp(project, dir);
    const transcript = path.join(project, 't.jsonl');
    fs.writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: '[T1 director → developer] reply-to: x\nStep T1a' } }) + '\n');
    const script = hookCommands(project, DEFAULT_LIMITS).pre.match(/"([^"]+)"/)![1];
    const write = (file: string) => spawnSync(process.execPath, [script, 'pre'], {
      input: JSON.stringify({ session_id: 's', transcript_path: transcript, tool_name: 'Write', tool_input: { file_path: file } }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    });
    const inGame = write(path.join(game, 'src', 'a.cs'));
    assert.equal(inGame.status, 0, inGame.stderr.toString());
    assert.equal(write(path.join(dir, 'elsewhere', 'a.cs')).status, 2);
    assert.equal(write(path.join(game, '.git', 'config')).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the folder list follows the setting into every set-up project', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  const [a, b, plain] = ['a', 'b', 'plain'].map(n => path.join(dir, n));
  const list = (p: string) => JSON.parse(fs.readFileSync(path.join(p, '.claude/agent-organizer/lib/projects.json'), 'utf8'));
  try {
    for (const p of [a, b]) {
      writeChanges(p, hookLibrary(path.join(root, 'out', 'src'), p, [a, b]));
    }
    fs.mkdirSync(plain);
    // b leaves the setting: it gets the new list too, and the folder that was never set up gets nothing.
    writeProjectLists([a, plain], [a, b, plain]);
    assert.deepEqual(list(a), [a, plain]);
    assert.deepEqual(list(b), [a, plain]);
    assert.deepEqual(fs.readdirSync(plain), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hooks join the settings without disturbing the rest', () => {
  const commands = hookCommands(path.resolve('/work/game'), { director: 100000, developer: 200000, auditor: 300000 });
  assert.match(commands.stop, /\.claude\/agent-organizer\/lib\/relay\/hooks\.js" stop director=100000 developer=200000 auditor=300000$/);
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node lint.js' }] };
  const old = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/old/.claude/agent-organizer/lib/relay/hooks.js" pre' }] };
  const settings = { permissions: { allow: ['Bash(dotnet test:*)'] }, hooks: { PreToolUse: [mine, old], SessionStart: [mine] } };
  const next = withHooks(settings, commands);
  assert.deepEqual(next.permissions, settings.permissions);
  assert.deepEqual(next.hooks.SessionStart, [mine]);
  assert.equal(next.hooks.PreToolUse.length, 2);
  assert.deepEqual(next.hooks.PreToolUse[0], mine);
  assert.equal(next.hooks.PreToolUse[1].hooks[0].command, commands.pre);
  assert.equal(next.hooks.Stop[0].hooks[0].command, commands.stop);
  // The Stop hook waits up to 240 s while a chat's run goes on: its timeout is above that (probe B1c).
  assert.equal(next.hooks.Stop[0].hooks[0].timeout, 300);
  assert.equal(next.hooks.PostToolUse.length, 1);
  assert.equal(next.hooks.PostToolUse[0].hooks[0].command, commands.post);
  // Both tool hooks see the shell, the edit tools, the agent host's chat tools (named mcp__host__..., probe A2c 4) and subagents.
  for (const entry of [next.hooks.PreToolUse[1], next.hooks.PostToolUse[0]]) {
    const matcher = new RegExp(`^(?:${entry.matcher})$`);
    assert.deepEqual(['Bash', 'PowerShell', 'Edit', 'mcp__host__send_message', 'mcp__host__create_session', 'Agent', 'Read', 'mcp__host__list_sessions'].map(t => matcher.test(t)),
      [true, true, true, true, true, true, false, false]);
  }
  assert.deepEqual(withHooks(next, commands), next, 'running the setup again changes nothing');
});

test("a Codex chat's hooks go in .codex/hooks.json, calling the same script", () => {
  const project = path.resolve('/work/game');
  const commands = hookCommands(project, DEFAULT_LIMITS, true);
  assert.match(commands.pre, /\.claude\/agent-organizer\/lib\/relay\/hooks\.js" pre codex$/);
  assert.match(commands.post, /hooks\.js" post codex$/);
  assert.match(commands.stop, /hooks\.js" stop codex director=\d+ developer=\d+ auditor=\d+$/);
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node lint.js' }] };
  const next = withHooks({ hooks: { PreToolUse: [mine] } }, commands, true);
  assert.deepEqual(next.hooks.PreToolUse[0], mine);
  assert.equal(next.hooks.Stop[0].hooks[0].command, commands.stop);
  // Codex names the shell and apply_patch Bash, and the agent host's tools by bare name (measured, B2e2).
  for (const entry of [next.hooks.PreToolUse[1], next.hooks.PostToolUse[0]]) {
    const matcher = new RegExp(`^(?:${entry.matcher})$`);
    assert.deepEqual(['Bash', 'send_message', 'create_session', 'mcp__host__create_session', 'exec_command', 'view_image', 'write_stdin'].map(t => matcher.test(t)),
      [true, true, true, true, false, false, false]);
  }
  assert.deepEqual(withHooks(next, commands, true), next, 'running the setup again changes nothing');
});

test('rules that make the developer wait for the owner are listed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  try {
    const claude = path.join(dir, 'CLAUDE.md');
    fs.writeFileSync(claude, [
      '# Rules',
      '## Approval gate',
      '1. Before creating any file or changing any code, post a change plan and wait',
      '   for the owner to reply "approved". The plan lists, briefly:',
      '2. Commits are pre-approved at verified points.',
    ].join('\n'));
    const note = path.join(dir, 'approval-before-changes.md');
    fs.writeFileSync(note, 'Before creating any file, present a brief plan and wait for approval.\n');
    assert.deepEqual(ruleConflicts([claude, note, path.join(dir, 'missing.md')], dir).map(c => `${c.kind} ${c.file}:${c.line}`),
      ['approval CLAUDE.md:2', 'approval CLAUDE.md:3', 'approval approval-before-changes.md:1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hook health: missing, stale or up to date, against the extension\'s own copy', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-health-'));
  const src = path.join(root, 'out', 'src');
  const settingsFile = path.join(project, '.claude', 'settings.local.json');
  const writeSettings = (s: object) => fs.writeFileSync(settingsFile, JSON.stringify(s));
  try {
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'none');
    writeChanges(project, templateChanges(path.join(root, 'templates'), project));
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'missing');

    writeChanges(project, hookLibrary(src, project));
    const current = withHooks({ permissions: { allow: ['Bash(npm test)'] } }, hookCommands(project, DEFAULT_LIMITS));
    writeSettings(current);
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'stale', 'set up before v0.9.9: no Codex hooks');
    const codexFile = path.join(project, '.codex', 'hooks.json');
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(codexFile, JSON.stringify(withHooks({}, hookCommands(project, DEFAULT_LIMITS, true), true)));
    assert.deepEqual(hookHealth(src, project, DEFAULT_LIMITS), { state: 'ok', text: 'Hooks up to date.' });

    // v0.6.0's settings: no PostToolUse hook.
    const { PostToolUse, ...old } = current.hooks;
    assert.ok(PostToolUse);
    writeSettings({ ...current, hooks: old });
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'stale');
    writeSettings(current);
    assert.equal(hookHealth(src, project, { ...DEFAULT_LIMITS, director: 120000 }).state, 'stale', 'a hand-over limit changed since setup');
    fs.writeFileSync(codexFile, JSON.stringify(withHooks({}, hookCommands(project, { ...DEFAULT_LIMITS, director: 120000 }, true), true)));
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'stale', 'the Codex hooks name an older limit');
    fs.writeFileSync(codexFile, JSON.stringify(withHooks({}, hookCommands(project, DEFAULT_LIMITS, true), true)));
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS, [project]).state, 'stale', 'the project folders changed since setup');
    writeChanges(project, hookLibrary(src, project, [project]));
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS, [project]).state, 'ok');
    fs.rmSync(path.join(project, '.claude/agent-organizer/lib/temp.json'));
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS, [project]).state, 'stale', 'set up before v0.9.10: no temp folder');
    writeChanges(project, hookLibrary(src, project));

    fs.appendFileSync(path.join(project, '.claude/agent-organizer/lib/relay/guard.js'), '\n// older copy\n');
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'stale');
    writeChanges(project, hookLibrary(src, project));
    fs.rmSync(path.join(project, '.claude/agent-organizer/lib/relay/hooks.js'));
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'missing');

    writeChanges(project, hookLibrary(src, project));
    writeSettings({ permissions: {} });
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'missing');
    fs.writeFileSync(settingsFile, '{ not json');
    assert.equal(hookHealth(src, project, DEFAULT_LIMITS).state, 'missing');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test("rules that give the owner a chat's job are listed: the memory notes of a project run by hand", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  try {
    // Lines from ZombieRTS2's memory notes director-chat-role and remind-fresh-dev-chat, with near-misses around them.
    const role = path.join(dir, 'director-chat-role.md');
    fs.writeFileSync(role, [
      "They run a director/advisor chat (reviews the developer chat's plans and reports, writes step prompts) and a developer chat (builds one approved step at a time). All decisions go through the owner.",
      '- Change nothing in the repo; every repo edit goes through the developer chat.',
      '- Never open game or editor windows; the owner does all visual testing.',
      "- Review from the developer's latest message as pasted; never read the developer's whole session.",
      '- When a phase ends, tell the owner to start a fresh director chat.',
    ].join('\n'));
    const fresh = path.join(dir, 'remind-fresh-dev-chat.md');
    fs.writeFileSync(fresh, [
      "Every time I give the owner a prompt for a new step, remind them to paste it into a fresh developer chat, not the previous step's chat.",
      'A reply within the same step goes to the same developer chat.',
    ].join('\n'));
    assert.deepEqual(ruleConflicts([role, fresh], dir).map(c => `${c.kind} ${c.file}:${c.line}`), [
      'role director-chat-role.md:1', 'role director-chat-role.md:4', 'role director-chat-role.md:5', 'role remind-fresh-dev-chat.md:1',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
