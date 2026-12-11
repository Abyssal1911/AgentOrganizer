import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { approvalConflicts, hookCommands, hookLibrary, templateChanges, withHooks, writeChanges } from '../src/relay/install';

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

test('the copied hook script runs on its own inside the project', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-setup-'));
  try {
    const lib = hookLibrary(path.join(root, 'out', 'src'), project);
    const files = lib.map(c => c.file);
    assert.ok(files.includes('.claude/agent-organizer/lib/relay/hooks.js'));
    assert.ok(files.includes('.claude/agent-organizer/lib/relay/guard.js'));
    assert.ok(!files.some(f => f.includes('panel') || f.includes('extension')), 'nothing that needs VS Code');
    writeChanges(project, lib);

    const transcript = path.join(project, 't.jsonl');
    fs.writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: '[T1 director → developer] reply-to: x\nStep T1a' } }) + '\n');
    const script = hookCommands(project, 250000).pre.match(/"([^"]+)"/)![1];
    const run = spawnSync(process.execPath, [script, 'pre'], {
      input: JSON.stringify({ session_id: 's', transcript_path: transcript, tool_name: 'Bash', tool_input: { command: 'git merge z2' } }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    });
    assert.equal(run.status, 2, run.stderr.toString());
    assert.match(run.stderr.toString(), /no git merge/);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('the hooks join the settings without disturbing the rest', () => {
  const commands = hookCommands(path.resolve('/work/game'), 200000);
  assert.match(commands.stop, /\.claude\/agent-organizer\/lib\/relay\/hooks\.js" stop 200000$/);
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
  assert.deepEqual(next.hooks.PostToolUse, [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: commands.post }] }]);
  assert.deepEqual(withHooks(next, commands), next, 'running the setup again changes nothing');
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
    assert.deepEqual(approvalConflicts([claude, note, path.join(dir, 'missing.md')], dir).map(c => `${c.file}:${c.line}`),
      ['CLAUDE.md:2', 'CLAUDE.md:3', 'approval-before-changes.md:1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
