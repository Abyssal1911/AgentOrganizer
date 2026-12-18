import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { forbiddenGit, guard, GuardContext, isSuccessor } from '../src/relay/guard';

test('git actions the owner keeps', () => {
  for (const command of [
    'git push', 'git push origin z1', 'cd repo && git merge u1d', 'git -C ../repo rebase main',
    'git reset --hard HEAD~1', 'git branch -D z1', 'git clean -fdx', '"C:/Program Files/Git/bin/git.exe" push',
  ]) {
    assert.ok(forbiddenGit(command), command);
  }
  for (const command of [
    'git status', 'git commit -m "push the merge"', 'git merge-base main z1', 'git stash push',
    'git log --oneline', 'git reset HEAD file.cs', 'git checkout -b z2 main', 'echo git push later',
  ]) {
    assert.equal(forbiddenGit(command), undefined, command);
  }
});

test('the usual shell forms of a forbidden git action are blocked', () => {
  // Audit 1's probe forms that passed the v0.6.0 guard.
  for (const command of [
    'cd x & git push', '(git push)', '$(git push)', '`git push`', 'echo "$(git push)"', 'x=`git push`',
    'sh -c "git push"', "bash -c 'git push origin'", 'bash -lc "cd x && git push"', 'cmd /c git push',
    'cmd.exe /c "git push"', 'powershell -c "git push"', 'pwsh -NoProfile -Command git push', '& git push',
    String.raw`& "C:\Program Files\Git\cmd\git.exe" push`, 'eval "git push"',
    'FOO=1 git push', 'env git push', 'env -i A=1 git push', 'command git push', 'xargs git push', 'nohup git push',
    'if true; then git push; fi', 'for b in a; do git push; done', 'while true; do git push; done', '{ git push; }',
    'git --git-dir .git push', 'git --git-dir=.git push', 'git --work-tree x push', 'git -c alias.p=push p',
    'git pull', 'git pull --rebase', 'git checkout -- .', 'git checkout .', 'git checkout HEAD -- .',
    'git restore .', 'git restore -- .', 'git restore --staged --worktree .', 'git restore :/',
    'git branch -dr origin/x', 'git branch --delete x', 'git merge --continue', 'git clean -fd',
  ]) {
    assert.ok(forbiddenGit(command), command);
  }
});

test('PowerShell wrappers of a forbidden git action are blocked (Audit 2)', () => {
  for (const command of ['iex "git push"', "Invoke-Expression 'git push origin main'", "Start-Process git -ArgumentList 'push'", 'Start-Process -FilePath git -ArgumentList push']) {
    assert.ok(forbiddenGit(command), command);
  }
  assert.equal(forbiddenGit('iex "git status"'), undefined);
});

test('what the roles need stays allowed, including the false blocks of v0.6.0', () => {
  for (const command of [
    'git merge --abort', 'git rebase --abort', 'git clean -n', 'git clean -nd', 'git clean --dry-run',
    'git commit -m "push; merge (rebase) & pull"', 'echo "git push"', "echo 'git push'", 'git log --grep=pull',
    'git restore --staged .', 'git restore src/a.ts', 'git checkout -- src/a.ts', 'git checkout main',
    'git branch -a', 'git diff && npm test', 'npm test 2>&1 | tail -5', 'GIT PUSH',
  ]) {
    assert.equal(forbiddenGit(command), undefined, command);
  }
});

const base = { phase: 'Z2', project: path.resolve('/work/game'), scratch: path.resolve('/tmp/ao/game/Z2'), memory: path.resolve('/home/.claude/projects/game/memory'), handoff: path.resolve('/work/game/handoff/Z2') };

test('where each role may write', () => {
  const dev: GuardContext = { role: 'developer', ...base };
  const director: GuardContext = { role: 'director', ...base };
  assert.equal(guard(dev, 'Edit', { file_path: 'src/sim/Zombies.cs' }), undefined);
  assert.equal(guard(dev, 'Write', { file_path: 'handoff/Z2/handover-developer-1.md' }), undefined);
  assert.equal(guard(dev, 'Write', { file_path: path.resolve('/tmp/ao/game/Z2/probe/a.cs') }), undefined);
  assert.equal(guard(dev, 'Write', { file_path: path.resolve('/home/.claude/projects/game/memory/z2.md') }), undefined);
  assert.equal(guard(dev, 'Write', { file_path: '.claude/notes.md' }), undefined);
  assert.ok(guard(dev, 'Write', { file_path: path.resolve('/work/other-project/x.cs') }));
  assert.ok(guard(dev, 'Edit', { file_path: '../other-project/x.cs' }));
  assert.ok(guard(director, 'Edit', { file_path: 'docs/plan.md' }));
  assert.equal(guard(director, 'Write', { file_path: path.resolve('/tmp/ao/game/Z2/copy/x.cs') }), undefined);
  assert.equal(guard(director, 'Read', { file_path: 'docs/plan.md' }), undefined);
  assert.ok(guard(director, 'Bash', { command: 'git push' }));
  // The director writes the charter, the auditor its report, and nothing else in the project.
  assert.equal(guard(director, 'Write', { file_path: 'handoff/Z2/charter.md' }), undefined);
  assert.equal(guard({ ...director, role: 'auditor' }, 'Write', { file_path: 'handoff/Z2/audit-1.md' }), undefined);
  assert.ok(guard(director, 'Write', { file_path: 'handoff/Z1/charter.md' }));
  assert.ok(guard(director, 'Edit', { file_path: 'docs/plan.md' }));
});

test('no role writes the organizer, git or another phase', () => {
  for (const role of ['developer', 'director', 'auditor'] as const) {
    for (const file of [
      '.claude/settings.json', '.claude/settings.local.json', '.claude/agent-organizer/phase-rules.md',
      '.claude/agent-organizer/lib/relay/guard.js', '.git/hooks/pre-commit', '.git/config', 'handoff/Z9/charter.md',
      'handoff/Z2b/x.md', 'HANDOFF/z1/x.md', '.CLAUDE/Settings.Local.json', '.codex/hooks.json', '.codex/config.toml',
    ]) {
      assert.match(guard({ role, ...base }, 'Write', { file_path: file }) ?? '', /Blocked/, `${role} ${file}`);
    }
    // The organizer's state in the scratch folder, such as the relay stop.
    for (const file of ['relay-tests.json', 'Relay-Stop.json']) {
      assert.match(guard({ role, ...base }, 'Edit', { file_path: path.join(base.scratch, file) }) ?? '', /Blocked/, `${role} ${file}`);
    }
  }
});

test("a Codex chat's apply_patch is checked as a write of each file it names, from the folder the command runs in", () => {
  const patch = (...lines: string[]) => ({ command: ["apply_patch <<'PATCH'", '*** Begin Patch', ...lines, '*** End Patch', 'PATCH'].join('\n') });
  const developer = { role: 'developer' as const, ...base };
  assert.equal(guard(developer, 'Bash', patch('*** Add File: src/a.ts', '+x', '*** Update File: src/b.ts', '@@', '-y', '+z')), undefined);
  assert.match(guard(developer, 'Bash', patch('*** Update File: src/a.ts', '*** Delete File: .claude/agent-organizer/phase-rules.md')) ?? '', /no role writes/);
  assert.match(guard(developer, 'Bash', patch('*** Update File: src/a.ts', '*** Move to: .codex/hooks.json')) ?? '', /no role writes/);
  assert.match(guard(developer, 'Bash', patch('*** Add File: ../elsewhere/x.ts')) ?? '', /outside the project/);
  assert.match(guard({ ...developer, role: 'director' }, 'Bash', patch('*** Add File: docs/plan.md')) ?? '', /changes nothing in the project/);
  assert.equal(guard({ ...developer, role: 'director' }, 'Bash', patch('*** Add File: handoff/Z2/notes.md')), undefined);
  // exec_command's workdir shows only as the hook's cwd (measured, B2e2): the paths resolve against it.
  const inOrganizer = { ...developer, cwd: path.join(base.project, '.claude', 'agent-organizer') };
  assert.match(guard(inOrganizer, 'Bash', patch('*** Update File: lib/relay/hooks.js')) ?? '', /no role writes/);
  assert.equal(guard(developer, 'Bash', { command: 'echo "*** Add File: .git/config"' }), undefined, 'not a patch');
});

test('a developer creates a chat in this project only as its own successor; the director and auditor are not limited', () => {
  const create = (role: GuardContext['role'], prompt: string, workspace?: string) => guard({ role, ...base, step: 'Z2a' }, 'mcp__host__create_session', { prompt, workspace });
  const step = '[Z2 director → developer Z2b] reply-to: x\n\nStep Z2b';
  // Audit 4's fakedir2: a chat with a director's hand-over header, naming the real director.
  for (const prompt of [step, '[Z2 director → director] reply-to: x\n\nYou continue as the director', '[Z2 auditor 2 → auditor 2] reply-to: x', 'Probe.']) {
    for (const workspace of [undefined, base.project, path.join(base.project, 'sub'), 'game', 'GAME', pathToFileURL(base.project).href]) {
      assert.match(create('developer', prompt, workspace) ?? '', /only in a throwaway project under /, `${prompt.slice(0, 20)} in ${workspace}`);
    }
  }
  for (const workspace of [undefined, base.project, 'game']) {
    assert.equal(create('developer', '[Z2 developer Z2a → developer Z2a] reply-to: x\n\nYou continue as the developer', workspace), undefined, `successor in ${workspace}`);
  }
  assert.equal(create('developer', 'Probe.', path.resolve('/tmp/ao/game/Z2/probe')), undefined, 'throwaway in scratch');
  // Only the scratch folder: Audit 5's path forms, and any folder outside it (B2f).
  for (const workspace of ['ZombieRTS2', '.', '..', 'game.code-workspace', path.resolve('/work/elsewhere'), '\\\\?\\' + base.project,
    path.resolve('/tmp/ao/game/Z1'), String.raw`\\localhost\c$\work\game`, String.raw`\\127.0.0.1\C$\work\game`]) {
    assert.match(create('developer', 'Probe.', workspace) ?? '', /only in a throwaway project under /, workspace);
  }
  for (const [role, prompt] of [['director', step], ['director', '[Z2 director → director] reply-to: x'], ['auditor', '[Z2 auditor 2 → auditor 2] reply-to: x']] as const) {
    assert.equal(create(role, prompt, base.project), undefined, `${role} ${prompt.slice(0, 20)}`);
  }
  assert.equal(isSuccessor('[Z2 developer Z2a → developer Z2a] reply-to: x', { role: 'developer', phase: 'Z1', step: 'Z2a' }), false, 'another phase');
  assert.equal(isSuccessor('[Z2 director → developer Z2a] reply-to: x', { role: 'director', phase: 'Z2' }), false);
});

test("a successor carries the chat's own step code or auditor number on both sides of its header (Audit 5, should-fix 1)", () => {
  const dev = { role: 'developer' as const, phase: 'A2', step: 'A2i' };
  assert.equal(isSuccessor('[A2 developer A2i → developer A2i] reply-to: x', dev), true);
  assert.equal(isSuccessor('[a2 developer A2i → developer A2i] reply-to: x', dev), true, 'the phase in any case');
  for (const header of ['[A2 developer A2j → developer A2j]', '[A2 developer A2i → developer A2j]', '[A2 developer → developer]', '[A2 developer A2i → developer]']) {
    assert.equal(isSuccessor(`${header} reply-to: x`, dev), false, header);
  }
  // A quick step is its step: A2c-quick hands over to A2c-quick or A2c.
  for (const header of ['[A2 developer A2c-quick → developer A2c-quick]', '[A2 developer A2c → developer A2c]']) {
    assert.equal(isSuccessor(`${header} reply-to: x`, { ...dev, step: 'A2c-quick' }), true, header);
  }
  const auditor = { role: 'auditor' as const, phase: 'A2', step: '5' };
  assert.equal(isSuccessor('[A2 auditor 5 → auditor 5] reply-to: x', auditor), true);
  assert.equal(isSuccessor('[A2 auditor 6 → auditor 6] reply-to: x', auditor), false);
  // A director carries no code; its real successor's header has none.
  assert.equal(isSuccessor('[A2 director → director] reply-to: x', { role: 'director', phase: 'A2' }), true);
  assert.equal(isSuccessor('[A2 director A2j → director A2j] reply-to: x', { role: 'director', phase: 'A2' }), false);
  assert.match(guard({ ...base, phase: 'A2', role: 'developer', step: 'A2i' }, 'mcp__host__create_session', { prompt: '[A2 developer A2j → developer A2j] reply-to: x' }) ?? '', /throwaway project/);
  // A header with no codes is no way round the scratch folder for a chat that carries one.
  assert.match(guard({ ...base, phase: 'A2', role: 'developer', step: 'A2i' }, 'mcp__host__create_session', { prompt: '[A2 developer → developer] reply-to: x', workspace: base.project }) ?? '', /throwaway project/);
});

test('a workspace is checked by its real folder: a junction in the scratch folder to the project is the project', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-guard-'));
  try {
    const project = path.join(dir, 'game');
    const scratch = path.join(dir, 'scratch', 'Z2');
    fs.mkdirSync(project);
    fs.mkdirSync(scratch, { recursive: true });
    fs.symlinkSync(project, path.join(scratch, 'jn'), 'junction');
    const ctx: GuardContext = { ...base, role: 'developer', project, scratch, handoff: path.join(project, 'handoff', 'Z2') };
    const create = (workspace: string) => guard(ctx, 'mcp__host__create_session', { prompt: 'Probe.', workspace });
    assert.match(create(path.join(scratch, 'jn')) ?? '', /throwaway project/);
    assert.match(create(path.join(scratch, 'jn', 'new')) ?? '', /throwaway project/, 'a folder not made yet, under the junction');
    assert.equal(create(path.join(scratch, 'probe')), undefined, 'a folder not made yet, in scratch');
    assert.equal(create(pathToFileURL(scratch).href), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a relay chat writes in the owner's other project folders as in its own", () => {
  const tools = path.resolve('/work/tools');
  const ctx = (role: GuardContext['role']): GuardContext => ({ role, ...base, projects: [tools] });
  assert.equal(guard(ctx('developer'), 'Write', { file_path: path.join(tools, 'src/a.ts') }), undefined);
  assert.match(guard(ctx('developer'), 'Write', { file_path: path.resolve('/work/elsewhere/x.cs') }) ?? '', /outside the project/);
  for (const role of ['developer', 'director', 'auditor'] as const) {
    for (const file of ['.claude/settings.local.json', '.claude/agent-organizer/lib/x.js', '.git/config', 'handoff/Z1/x.md']) {
      assert.match(guard(ctx(role), 'Write', { file_path: path.join(tools, file) }) ?? '', /no role writes/, `${role} ${file}`);
    }
  }
  for (const role of ['director', 'auditor'] as const) {
    assert.match(guard(ctx(role), 'Edit', { file_path: path.join(tools, 'docs/a.md') }) ?? '', /changes nothing in the project/, role);
    assert.equal(guard(ctx(role), 'Write', { file_path: path.join(tools, 'handoff/Z2/notes.md') }), undefined, role);
  }
  // A listed folder that holds the memory folder: memory stays the director's, the rest of the folder does not.
  const home = { role: 'director' as const, ...base, projects: [path.resolve('/home')] };
  assert.equal(guard(home, 'Write', { file_path: path.join(base.memory, 'z2.md') }), undefined);
  assert.ok(guard(home, 'Write', { file_path: path.resolve('/home/x.md') }));
  // Regression guards: the git rules read the command, wherever it runs.
  for (const command of ['cd /work/tools && git push', 'git -C /work/tools reset --hard', 'git -C /work/tools branch -D z1']) {
    assert.ok(guard(ctx('developer'), 'Bash', { command }), command);
  }
  // The scratch folder inside a listed folder is still scratch (B2 Audit 1).
  assert.equal(guard({ ...ctx('developer'), projects: [path.resolve('/tmp')] }, 'mcp__host__create_session', { prompt: 'Probe.', workspace: path.join(base.scratch, 'probe') }), undefined);
  // A listed folder nested inside the own project keeps its protection; the deepest listed folder wins (B2 Audit 1, should-fix 2).
  const nested = path.join(base.project, 'AO');
  const inner = (role: GuardContext['role']): GuardContext => ({ role, ...base, projects: [nested] });
  for (const file of ['.git/HEAD', '.claude/agent-organizer/lib/relay/hooks.js']) {
    assert.match(guard(inner('developer'), 'Write', { file_path: path.join(nested, file) }) ?? '', /no role writes/, file);
  }
  assert.equal(guard(inner('director'), 'Write', { file_path: path.join(nested, 'handoff/Z2/x.md') }), undefined);
  assert.match(guard(inner('director'), 'Write', { file_path: path.join(nested, 'docs/x.md') }) ?? '', /changes nothing/);
  assert.match(guard(inner('developer'), 'Write', { file_path: path.join(base.project, '.git/HEAD') }) ?? '', /no role writes/);
  assert.equal(guard(inner('developer'), 'Write', { file_path: path.join(nested, 'src/a.ts') }), undefined);
  // A chat a developer opens in another project is a real chat in a real project.
  for (const workspace of [tools, 'tools', pathToFileURL(path.join(tools, 'src')).href]) {
    assert.match(guard(ctx('developer'), 'mcp__host__create_session', { prompt: 'Probe.', workspace }) ?? '', /throwaway project/, workspace);
  }
});

test('every chat and subagent a relay chat starts runs on its own model: it names none', () => {
  for (const role of ['developer', 'director', 'auditor'] as const) {
    const ctx = { role, ...base };
    const prompt = `[Z2 ${role} → ${role}] reply-to: x`;
    // A created chat runs its creator's model, whatever it is (the chat's model is tested in relay-hooks.test.ts).
    assert.equal(guard(ctx, 'mcp__host__create_session', { prompt }), undefined, `${role} create_session`);
    // The host takes the picker's names, and a name can move the chat to another provider (plan item 0c): the chat's own included.
    for (const model of ['', 'claude-opus-5-5', 'Opus 5.5', 'claude-sonnet-5.5', 'gpt-6.3-astra']) {
      assert.match(guard(ctx, 'mcp__host__create_session', { prompt, model }) ?? '', /name no model/, `${role} create_session ${model}`);
    }
    // Measured (B2d): a subagent with no model runs its chat's exact model; an alias picks that family's default version.
    assert.equal(guard(ctx, 'Agent', { prompt: 'Find x.' }), undefined, `${role} Agent`);
    assert.equal(guard(ctx, 'Agent', { prompt: 'Find x.', subagent_type: 'Explore' }), undefined, `${role} Explore`);
    for (const model of ['opus', 'sonnet', 'haiku', 'fable', '']) {
      assert.match(guard(ctx, 'Agent', { prompt: 'Find x.', model }) ?? '', /name no model/, `${role} Agent ${model}`);
    }
    // A fork always runs its parent's model and ignores the argument.
    assert.equal(guard(ctx, 'Agent', { prompt: 'Find x.', subagent_type: 'fork', model: 'haiku' }), undefined, `${role} fork`);
  }
});
