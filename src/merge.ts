import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * The Merge button: merges the branch the director proposed into its target
 * without a checkout (git merge-tree, git 2.38 or later), so the project's
 * folder and every chat working in it stay as they are. The proposal is data
 * the organizer checks (two existing local branches, a commit on the first
 * and a one-line message), never a command it runs. Only the owner's click runs it; nothing is pushed.
 */

/** The file the director writes at the end of a run, in the phase's handoff folder. */
export const PROPOSAL_FILE = 'merge-proposal.json';
const FIELDS = ['branch', 'target', 'commit', 'message'];
const MESSAGE_MAX = 200;
const AGAIN = 'Ask the director to write the proposal again.';

export interface MergePlan {
  branch: string;
  target: string;
  /** The commit the proposal was written for, in full: the merge takes it, not the branch's later commits. */
  commit: string;
  /** Commits on the branch after the proposed one: not part of the merge. */
  later: number;
  /** The merge commit's message. */
  message: string;
  /** Files changed but not committed on the proposed branch: they are not part of the merge. */
  uncommitted: number;
}

/** What the button shows: the merge to run, or why the proposal was refused. */
export interface MergeOffer {
  /** The proposal's path in the project, with forward slashes. */
  file: string;
  plan?: MergePlan;
  refused?: string;
}

export interface MergeResult {
  ok: boolean;
  text: string;
}

function git(project: string, ...args: string[]): { code: number | null; out: string; err: string } {
  const r = spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

function branchExists(project: string, name: string): boolean {
  return git(project, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`).code === 0;
}

/** The newest phase proposal not yet merged, checked; undefined when there is none. */
export function mergeProposal(project: string): MergeOffer | undefined {
  for (const { file } of proposals(project)) {
    const offer = checkOffer(project, file);
    if (offer) {
      return offer;
    }
  }
  return undefined;
}

/** Changes when a proposal is written, so a caller can keep the last offer until then. */
export function proposalStamp(project: string): string {
  return proposals(project).map(p => `${p.file}@${p.at}`).join('|');
}

function checkOffer(project: string, file: string): MergeOffer | undefined {
  const rel = path.relative(project, file).split(path.sep).join('/');
  const checked = checkProposal(project, fs.readFileSync(file, 'utf8'));
  if (typeof checked === 'string') {
    return { file: rel, refused: `Merge proposal refused (${rel}): ${checked} ${AGAIN}` };
  }
  if (git(project, 'merge-base', '--is-ancestor', checked.commit, checked.target).code === 0) {
    return undefined;
  }
  const folder = checkedOutAt(project, checked.target);
  if (folder) {
    return { file: rel, refused: checkedOutText(checked.target, folder) };
  }
  const later = Number(git(project, 'rev-list', '--count', `${checked.commit}..refs/heads/${checked.branch}`).out);
  return { file: rel, plan: { ...checked, later, uncommitted: uncommitted(project, checked.branch) } };
}

/** Every phase's proposal, newest first. */
function proposals(project: string): { file: string; at: number }[] {
  const handoff = path.join(project, 'handoff');
  return (fs.existsSync(handoff) ? fs.readdirSync(handoff) : [])
    .map(phase => path.join(handoff, phase, PROPOSAL_FILE))
    .filter(file => fs.existsSync(file))
    .map(file => ({ file, at: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.at - a.at);
}

/** The proposal's branch, target, commit and message, or why it is refused: exactly those four fields, naming two existing local branches and a commit on the first. */
function checkProposal(project: string, text: string): Omit<MergePlan, 'later' | 'uncommitted'> | string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return 'it is not valid JSON.';
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return 'it is not a JSON object.';
  }
  const extra = Object.keys(data).filter(k => !FIELDS.includes(k));
  if (extra.length) {
    return `it has fields beyond branch, target, commit and message: ${extra.join(', ')}.`;
  }
  const { branch, target, commit, message } = data as Record<string, unknown>;
  if (commit === undefined && typeof message === 'string') {
    return 'it names no commit (a proposal from before v0.8.1), so later commits on its branch would ride along.';
  }
  if (typeof branch !== 'string' || typeof target !== 'string' || typeof commit !== 'string' || typeof message !== 'string') {
    return 'it needs a branch, a target, a commit and a message, each as text.';
  }
  for (const name of [branch, target]) {
    if (name.startsWith('-') || git(project, 'check-ref-format', '--branch', name).code !== 0) {
      return `"${name}" is not a branch name.`;
    }
    if (!branchExists(project, name)) {
      return `there is no branch "${name}" in this project.`;
    }
  }
  if (branch === target) {
    return 'the branch and the target are the same branch.';
  }
  if (!message.trim() || message.length > MESSAGE_MAX || /[\x00-\x1f\x7f]/.test(message)) {
    return `the message must be one line of at most ${MESSAGE_MAX} characters.`;
  }
  const full = checkCommit(project, branch, commit);
  return full.refused ?? { branch, target, commit: full.id, message };
}

/** The proposed commit's full id, or why it is refused: not a hash, not in the project, or not on the branch. */
function checkCommit(project: string, branch: string, commit: string): { id: string; refused?: undefined } | { refused: string } {
  if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
    return { refused: `"${commit}" is not a commit hash.` };
  }
  // Objects only, never refs: a branch named like the hash does not redirect the proposal.
  const ids = git(project, 'rev-parse', `--disambiguate=${commit}`).out.split('\n').filter(id => git(project, 'cat-file', '-t', id).out === 'commit');
  if (ids.length !== 1) {
    return { refused: `there is no commit ${commit} in this project.` };
  }
  if (git(project, 'merge-base', '--is-ancestor', ids[0], `refs/heads/${branch}`).code !== 0) {
    return { refused: `commit ${commit} is not on ${branch}.` };
  }
  return { id: ids[0] };
}

/** Uncommitted files, when the proposed branch is the one checked out; the handoff folder does not count. */
function uncommitted(project: string, branch: string): number {
  if (git(project, 'rev-parse', '--abbrev-ref', 'HEAD').out !== branch) {
    return 0;
  }
  const status = git(project, 'status', '--porcelain', '--', '.', ':(exclude)handoff');
  return status.out ? status.out.split('\n').length : 0;
}

/** Merges with a merge commit on the target, or explains why not and what to do; on any failure the target is unchanged. */
export function mergeBranch(project: string, plan: MergePlan): MergeResult {
  const { branch, target, commit: proposed } = plan;
  const folder = checkedOutAt(project, target);
  if (folder) {
    return { ok: false, text: checkedOutText(target, folder) };
  }
  const old = git(project, 'rev-parse', `refs/heads/${target}`).out;
  const tree = git(project, 'merge-tree', '--write-tree', '--name-only', target, proposed);
  if (tree.code === 1) {
    const lines = tree.out.split('\n');
    const files = lines.slice(1, lines.indexOf('') > 0 ? lines.indexOf('') : undefined);
    return {
      ok: false,
      text: `Not merged: ${branch} and ${target} conflict in ${files.join(', ')}. ${target} is unchanged. `
        + `To resolve by hand, in a terminal: git switch ${target}, git merge ${branch}, fix the files, commit.`,
    };
  }
  if (tree.code !== 0) {
    return { ok: false, text: `Not merged: git merge-tree failed (${tree.err || tree.out}). The Merge button needs git 2.38 or later: update git, or merge in git yourself.` };
  }
  const commit = git(project, 'commit-tree', tree.out.split('\n')[0], '-p', target, '-p', proposed, '-m', plan.message);
  const moved = commit.code === 0
    ? git(project, 'update-ref', '-m', `agent-organizer: merge ${branch}`, `refs/heads/${target}`, commit.out, old)
    : commit;
  if (moved.code !== 0) {
    return { ok: false, text: `Not merged: ${moved.err || moved.out}. ${target} is unchanged. Press Merge again; if it fails again, merge in git yourself.` };
  }
  return { ok: true, text: `Merged ${branch} into ${target}: ${commit.out.slice(0, 7)}. Nothing was pushed.` };
}

function checkedOutText(target: string, folder: string): string {
  return `Not merged: ${target} is checked out in ${folder}, and moving it would leave that folder's files behind. `
    + 'Switch that folder to another branch, then press Merge again; or merge in git yourself.';
}

/** The folder where the branch is checked out, if any worktree has it. */
function checkedOutAt(project: string, branch: string): string | undefined {
  let folder: string | undefined;
  for (const line of git(project, 'worktree', 'list', '--porcelain').out.split('\n')) {
    if (line.startsWith('worktree ')) {
      folder = line.slice('worktree '.length);
    } else if (line === `branch refs/heads/${branch}`) {
      return folder;
    }
  }
  return undefined;
}
