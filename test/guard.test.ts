import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { forbiddenGit, guard, GuardContext } from '../src/relay/guard';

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

test('where each role may write', () => {
  const base = { project: path.resolve('/work/game'), scratch: path.resolve('/tmp/ao/game/Z2'), memory: path.resolve('/home/.claude/projects/game/memory') };
  const dev: GuardContext = { role: 'developer', ...base };
  const director: GuardContext = { role: 'director', ...base };
  assert.equal(guard(dev, 'Edit', { file_path: 'src/sim/Zombies.cs' }), undefined);
  assert.equal(guard(dev, 'Write', { file_path: path.resolve('/tmp/ao/game/Z2/probe/a.cs') }), undefined);
  assert.equal(guard(dev, 'Write', { file_path: path.resolve('/home/.claude/projects/game/memory/z2.md') }), undefined);
  assert.ok(guard(dev, 'Write', { file_path: path.resolve('/work/other-project/x.cs') }));
  assert.ok(guard(dev, 'Edit', { file_path: '../other-project/x.cs' }));
  assert.ok(guard(director, 'Edit', { file_path: 'docs/plan.md' }));
  assert.equal(guard(director, 'Write', { file_path: path.resolve('/tmp/ao/game/Z2/copy/x.cs') }), undefined);
  assert.equal(guard(director, 'Read', { file_path: 'docs/plan.md' }), undefined);
  assert.ok(guard(director, 'Bash', { command: 'git push' }));
  // In a relay the director writes the charter, and nothing else in the project.
  const relayDirector: GuardContext = { ...director, handoff: path.resolve('/work/game/handoff/Z2') };
  assert.equal(guard(relayDirector, 'Write', { file_path: 'handoff/Z2/charter.md' }), undefined);
  assert.ok(guard(relayDirector, 'Write', { file_path: 'handoff/Z1/charter.md' }));
  assert.ok(guard(relayDirector, 'Edit', { file_path: 'docs/plan.md' }));
});
