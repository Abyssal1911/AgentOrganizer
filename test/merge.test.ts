import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { mergeBranch, mergeProposal } from '../src/merge';

/** A throwaway repo: main with one file, branch a2 changing it, the project checked out on a2. */
function repo(): { dir: string; git: (...args: string[]) => string; head: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-merge-'));
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'a\nb\nc\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'a2');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'a\nB2\nc\n');
  git('commit', '-qam', 'a2 work');
  return { dir, git, head: git('rev-parse', 'HEAD') };
}

/** Writes a phase's merge proposal: an object as JSON, a string as it is. */
function propose(dir: string, proposal: object | string, phase = 'A2'): void {
  fs.mkdirSync(path.join(dir, 'handoff', phase), { recursive: true });
  fs.writeFileSync(path.join(dir, 'handoff', phase, 'merge-proposal.json'), typeof proposal === 'string' ? proposal : JSON.stringify(proposal));
}

const valid = { branch: 'a2', target: 'main', message: 'Merge A2: role texts, guard, board' };
/** A proposal for the commit given, and the plan the button runs for it. */
const at = (commit: string) => ({ ...valid, commit });
const planAt = (commit: string) => ({ ...at(commit), later: 0, uncommitted: 0 });

test('the proposal names the branch, the target, the message and the uncommitted files', () => {
  const { dir, git, head } = repo();
  try {
    assert.equal(mergeProposal(dir), undefined, 'no proposal, no button');
    fs.writeFileSync(path.join(dir, 'loose.txt'), 'x');
    propose(dir, at(head.slice(0, 7)));
    assert.deepEqual(mergeProposal(dir), { file: 'handoff/A2/merge-proposal.json', plan: { ...planAt(head), uncommitted: 1 } }, 'the handoff folder does not count');
    git('switch', '-qc', 'other');
    assert.equal(mergeProposal(dir)?.plan?.uncommitted, 0, 'uncommitted files count only on the proposed branch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a proposal carrying anything beyond a merge is refused, with what to do next', () => {
  const { dir, git, head } = repo();
  try {
    const before = git('rev-parse', 'main');
    git('switch', '-qc', 'other', 'main');
    fs.writeFileSync(path.join(dir, 'g.txt'), 'x');
    git('add', '.');
    git('commit', '-qm', 'elsewhere');
    const elsewhere = git('rev-parse', 'HEAD');
    const ok = at(head);
    const refusals: [object | string, RegExp][] = [
      ['git push --force', /is not valid JSON/],
      [{ ...ok, command: 'git push' }, /fields beyond branch, target, commit and message: command/],
      [{ branch: 'a2', target: 'main', commit: head }, /needs a branch, a target, a commit and a message/],
      [valid, /it names no commit/],
      [{ ...ok, branch: '--force' }, /"--force" is not a branch name/],
      [{ ...ok, branch: 'a2; git push' }, /"a2; git push" is not a branch name/],
      [{ ...ok, target: 'release' }, /there is no branch "release"/],
      [{ ...ok, target: 'a2' }, /the same branch/],
      [{ ...ok, message: 'one\ngit push' }, /one line of at most 200/],
      [{ ...ok, message: 'x'.repeat(201) }, /one line of at most 200/],
      [{ ...ok, commit: 'a2' }, /"a2" is not a commit hash/],
      [{ ...ok, commit: '--all' }, /"--all" is not a commit hash/],
      [{ ...ok, commit: 'abcdef1' }, /there is no commit abcdef1/],
      [{ ...ok, commit: elsewhere }, /is not on a2/],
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
  const { dir, git, head } = repo();
  try {
    git('branch', 'b3', 'main');
    propose(dir, { ...at(git('rev-parse', 'main')), branch: 'b3' }, 'B3');
    assert.equal(mergeProposal(dir), undefined, 'b3 is already in main');
    propose(dir, at(head), 'A2');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(path.join(dir, 'handoff', 'A2', 'merge-proposal.json'), old, old);
    assert.equal(mergeProposal(dir)?.plan?.branch, 'a2', 'the newer B3 proposal is merged, so the older A2 one shows');
    git('branch', 'c4', 'a2');
    propose(dir, { ...at(head), branch: 'c4' }, 'C4');
    assert.equal(mergeProposal(dir)?.plan?.branch, 'c4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commits after the proposal are not part of its merge', () => {
  const { dir, git, head } = repo();
  try {
    fs.writeFileSync(path.join(dir, 'late.txt'), 'not proposed');
    git('add', '.');
    git('commit', '-qm', 'later work');
    propose(dir, at(head));
    const plan = mergeProposal(dir)?.plan;
    assert.deepEqual(plan, { ...planAt(head), later: 1 }, 'one later commit, named apart');
    assert.equal(mergeBranch(dir, plan!).ok, true);
    assert.equal(git('log', '-1', '--format=%P', 'main').split(' ')[1], head, 'the proposed commit is the second parent');
    assert.equal(git('ls-tree', '--name-only', 'main'), 'f.txt', 'the later file did not ride along');
    assert.equal(mergeProposal(dir), undefined, 'merged: the later commit is not offered under this proposal');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch named like the proposed hash does not redirect the proposal', () => {
  const { dir, git, head } = repo();
  try {
    fs.writeFileSync(path.join(dir, 'late.txt'), 'not proposed');
    git('add', '.');
    git('commit', '-qm', 'later work');
    // Audit 4's hexclone: a branch named like the proposal's short hash, at the later commit.
    git('branch', head.slice(0, 7), 'HEAD');
    propose(dir, at(head.slice(0, 7)));
    assert.deepEqual(mergeProposal(dir)?.plan, { ...planAt(head), commit: head, later: 1 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a clean merge makes a merge commit on the target; the project stays on its branch', () => {
  const { dir, git, head } = repo();
  try {
    const result = mergeBranch(dir, planAt(head));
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
  const { dir, git, head } = repo();
  try {
    git('switch', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'f.txt'), 'a\nMAIN\nc\n');
    git('commit', '-qam', 'main work');
    git('switch', '-q', 'a2');
    const before = git('rev-parse', 'main');
    const result = mergeBranch(dir, planAt(head));
    assert.equal(result.ok, false);
    assert.match(result.text, /^Not merged: a2 and main conflict in f\.txt\. main is unchanged\./);
    assert.equal(git('rev-parse', 'main'), before);
    assert.equal(git('status', '--porcelain'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a target checked out in another worktree is left alone', () => {
  const { dir, git, head } = repo();
  const other = `${dir}-wt`;
  try {
    git('worktree', 'add', '-q', other, 'main');
    const before = git('rev-parse', 'main');
    const result = mergeBranch(dir, planAt(head));
    assert.equal(result.ok, false);
    assert.match(result.text, /main is checked out in .*-wt/);
    assert.match(result.text, /Switch that folder to another branch, then press Merge again; or merge in git yourself\.$/);
    assert.equal(git('rev-parse', 'main'), before);
    propose(dir, at(head));
    assert.match(mergeProposal(dir)?.refused ?? '', /main is checked out in .*-wt.*then press Merge again/, 'the button gives the reason before the click');
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
