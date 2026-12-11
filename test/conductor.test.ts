import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { conductorEnv } from '../src/conductor/env';
import { applyDecision, autoApproves, pendingFor } from '../src/conductor/flow';
import { forbiddenGit, guard, GuardContext } from '../src/conductor/guard';
import { route } from '../src/conductor/protocol';

test('the director routes with its last routing line', () => {
  const r = route('director', 'Plan looks right.\n\n@@TO developer\nApproved, with one change:\n1. ...');
  assert.deepEqual(r, { to: 'developer', newSession: false, text: 'Approved, with one change:\n1. ...', note: 'Plan looks right.', phaseDone: false });

  const quoted = 'It said "@@TO owner" inline, which is not a line.\n@@TO new-developer\nStep Z2: distance map.';
  assert.equal(route('director', quoted).to, 'developer');
  assert.equal(route('director', quoted).newSession, true);

  const question = 'Two options.\n@@TO owner\n1. Paint over zombies:\n   a) remove them\n   b) jump to the nearest cell';
  assert.equal(route('director', question).to, 'owner');

  const done = route('director', 'All steps pass.\n@@PHASE-DONE\nZ2 built: distance map, 12 checks.');
  assert.equal(done.phaseDone, true);
  assert.equal(done.to, 'owner');

  const missing = route('director', 'I forgot the routing line.');
  assert.equal(missing.to, 'owner');
  assert.equal(missing.text, 'I forgot the routing line.');
});

test('the developer always answers the director, the auditor the owner', () => {
  assert.equal(route('developer', '@@TO owner\nplease merge').to, 'director');
  assert.equal(route('auditor', 'Verdict: sound.').to, 'owner');
});

test('the owner\'s decisions', () => {
  const plan = pendingFor(4, 'developer', 'Plan: ...', 'handoff/Z2/004-developer.md');
  assert.deepEqual(applyDecision(plan, { pendingId: 4, action: 'send' }), {
    delivery: { from: 'developer', to: 'director', text: 'Plan: ...', newSession: false, file: 'handoff/Z2/004-developer.md' },
  });

  const stepPrompt = pendingFor(5, 'director', 'Ready.\n@@TO new-developer\nStep Z2: ...', 'f');
  const edited = applyDecision(stepPrompt, { pendingId: 5, action: 'send', text: 'Step Z2: ... (owner edit)' });
  assert.deepEqual(edited, { delivery: { from: 'director', to: 'developer', text: 'Step Z2: ... (owner edit)', newSession: true, file: 'f' } });

  // Sending back to the sender comes from the owner.
  const back = applyDecision(stepPrompt, { pendingId: 5, action: 'send', to: 'director', text: 'Make it smaller.' });
  assert.deepEqual(back, { delivery: { from: 'owner', to: 'director', text: 'Make it smaller.', newSession: false, file: undefined } });

  // An answer to the director's question goes to the director by default.
  const question = pendingFor(6, 'director', '@@TO owner\nWhich speed?', 'g');
  assert.deepEqual(applyDecision(question, { pendingId: 6, action: 'send', text: '1.5 m/s' }),
    { delivery: { from: 'owner', to: 'director', text: '1.5 m/s', newSession: false, file: undefined } });

  assert.deepEqual(applyDecision(question, { pendingId: 6, action: 'stop' }), { end: 'stopped' });
  assert.deepEqual(applyDecision(question, { pendingId: 6, action: 'finish' }), { end: 'done' });
});

test('a message the owner composes is the owner\'s, even to the intended recipient', () => {
  const plan = pendingFor(4, 'developer', 'Plan: ...', 'f');
  assert.deepEqual(applyDecision(plan, { pendingId: 4, action: 'send', to: 'director', text: 'Ignore that plan.', composed: true }),
    { delivery: { from: 'owner', to: 'director', text: 'Ignore that plan.', newSession: false, file: undefined } });
});

test('what auto mode sends without the owner', () => {
  const on = { autoApprove: true, pauseAtNewStep: true, models: {} };
  assert.equal(autoApproves(pendingFor(1, 'developer', 'Report', 'f'), on), true);
  assert.equal(autoApproves(pendingFor(1, 'director', 'OK.\n@@TO developer\nGo on.', 'f'), on), true);
  assert.equal(autoApproves(pendingFor(1, 'director', 'Next.\n@@TO new-developer\nStep Z2: ...', 'f'), on), false);
  assert.equal(autoApproves(pendingFor(1, 'director', 'Next.\n@@TO new-developer\nStep Z2: ...', 'f'), { ...on, pauseAtNewStep: false }), true);
  assert.equal(autoApproves(pendingFor(1, 'director', 'Q.\n@@TO owner\nWhich speed?', 'f'), on), false);
  assert.equal(autoApproves(pendingFor(1, 'director', 'Done.\n@@PHASE-DONE\nAll built.', 'f'), on), false);
  assert.equal(autoApproves(pendingFor(1, 'auditor', 'Verdict', 'f'), on), false);
  assert.equal(autoApproves(pendingFor(1, 'developer', 'Report', 'f'), { ...on, autoApprove: false }), false);
});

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

test('the conductor bills only the owner\'s key', () => {
  const env = conductorEnv('sk-ant-owner', {
    PATH: '/bin', ANTHROPIC_AUTH_TOKEN: 'proxy', ANTHROPIC_BASE_URL: 'http://proxy', anthropic_api_key: 'old', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: '/c',
  });
  assert.deepEqual(env, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', ELECTRON_RUN_AS_NODE: '1', ANTHROPIC_API_KEY: 'sk-ant-owner' });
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
});
