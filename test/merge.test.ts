import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { mergeBranch, mergeProposal } from '../src/merge';

/** A throwaway repo: main with one file, branch a2 changing it, the project checked out on a2. */
function repo(): { dir: string; git: (...args: string[]) => string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-merge-'));
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'a\nb\nc\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'a2');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'a\nB2\nc\n');
  git('commit', '-qam', 'a2 work');
  return { dir, git };
}

/** Writes a phase's merge proposal: an object as JSON, a string as it is. */
function propose(dir: string, proposal: object | string, phase = 'A2'): void {
  fs.mkdirSync(path.join(dir, 'handoff', phase), { recursive: true });
  fs.writeFileSync(path.join(dir, 'handoff', phase, 'merge-proposal.json'), typeof proposal === 'string' ? proposal : JSON.stringify(proposal));
}

const valid = { branch: 'a2', target: 'main', message: 'Merge A2: role texts, guard, board' };

test('the proposal names the branch, the target, the message and the uncommitted files', () => {
  const { dir, git } = repo();
  try {
    assert.equal(mergeProposal(dir), undefined, 'no proposal, no button');
    fs.writeFileSync(path.join(dir, 'loose.txt'), 'x');
    propose(dir, valid);
    assert.deepEqual(mergeProposal(dir), { file: 'handoff/A2/merge-proposal.json', plan: { ...valid, uncommitted: 1 } }, 'the handoff folder does not count');
    git('switch', '-qc', 'other');
    assert.equal(mergeProposal(dir)?.plan?.uncommitted, 0, 'uncommitted files count only on the proposed branch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a proposal carrying anything beyond a merge is refused, with what to do next', () => {
  const { dir, git } = repo();
  try {
    const before = git('rev-parse', 'main');
    const refusals: [object | string, RegExp][] = [
      ['git push --force', /is not valid JSON/],
      [{ ...valid, command: 'git push' }, /fields beyond branch, target and message: command/],
      [{ branch: 'a2', target: 'main' }, /needs a branch, a target and a message/],
      [{ ...valid, branch: '--force' }, /"--force" is not a branch name/],
      [{ ...valid, branch: 'a2; git push' }, /"a2; git push" is not a branch name/],
      [{ ...valid, target: 'release' }, /there is no branch "release"/],
      [{ ...valid, target: 'a2' }, /the same branch/],
      [{ ...valid, message: 'one\ngit push' }, /one line of at most 200/],
      [{ ...valid, message: 'x'.repeat(201) }, /one line of at most 200/],
    ];
    for (const [proposal, reason] of refusals) {
      propose(dir, proposal);
      const offer = mergeProposal(dir);
      assert.equal(offer?.plan, undefined, JSON.stringify(proposal));
      assert.match(offer?.refused ?? '', reason);
      assert.match(offer?.refused ?? '', /Ask the director to write the proposal again\.$/);
    }
    assert.equal(git('rev-parse', 'main'), before, 'nothing was merged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a proposal already merged offers nothing and hides no older one; of the rest the newest wins', () => {
  const { dir, git } = repo();
  try {
    git('branch', 'b3', 'main');
    propose(dir, { ...valid, branch: 'b3' }, 'B3');
    assert.equal(mergeProposal(dir), undefined, 'b3 is already in main');
    propose(dir, valid, 'A2');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(path.join(dir, 'handoff', 'A2', 'merge-proposal.json'), old, old);
    assert.equal(mergeProposal(dir)?.plan?.branch, 'a2', 'the newer B3 proposal is merged, so the older A2 one shows');
    git('branch', 'c4', 'a2');
    propose(dir, { ...valid, branch: 'c4' }, 'C4');
    assert.equal(mergeProposal(dir)?.plan?.branch, 'c4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a clean merge makes a merge commit on the target; the project stays on its branch', () => {
  const { dir, git } = repo();
  try {
    const result = mergeBranch(dir, { ...valid, uncommitted: 0 });
    assert.equal(result.ok, true, result.text);
    assert.match(result.text, /^Merged a2 into main: [0-9a-f]{7}\. Nothing was pushed\.$/);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'a2');
    assert.equal(git('log', '-1', '--format=%P', 'main').split(' ').length, 2, 'a merge commit with two parents');
    assert.equal(git('show', 'main:f.txt'), 'a\nB2\nc');
    assert.equal(git('log', '-1', '--format=%s', 'main'), valid.message);
    assert.equal(git('status', '--porcelain'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a conflict changes nothing and names the files', () => {
  const { dir, git } = repo();
  try {
    git('switch', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'f.txt'), 'a\nMAIN\nc\n');
    git('commit', '-qam', 'main work');
    git('switch', '-q', 'a2');
    const before = git('rev-parse', 'main');
    const result = mergeBranch(dir, { ...valid, uncommitted: 0 });
    assert.equal(result.ok, false);
    assert.match(result.text, /^Not merged: a2 and main conflict in f\.txt\. main is unchanged\./);
    assert.equal(git('rev-parse', 'main'), before);
    assert.equal(git('status', '--porcelain'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a target checked out in another worktree is left alone', () => {
  const { dir, git } = repo();
  const other = `${dir}-wt`;
  try {
    git('worktree', 'add', '-q', other, 'main');
    const before = git('rev-parse', 'main');
    const result = mergeBranch(dir, { ...valid, uncommitted: 0 });
    assert.equal(result.ok, false);
    assert.match(result.text, /main is checked out in .*-wt/);
    assert.match(result.text, /Switch that folder to another branch, then press Merge again; or merge in git yourself\.$/);
    assert.equal(git('rev-parse', 'main'), before);
    propose(dir, valid);
    assert.match(mergeProposal(dir)?.refused ?? '', /main is checked out in .*-wt.*then press Merge again/, 'the button gives the reason before the click');
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
