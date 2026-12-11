import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/** A file's stamp, by its path in the project; HEAD is the commit checked out. */
export type Snapshot = Record<string, string>;

/** Git status records read per snapshot; past this many, the rest are not compared, so a snapshot stays small. */
const MAX_GIT_ENTRIES = 2000;
/** Where the path starts in a record of git status --porcelain=v2. */
const PATH_FIELD: Record<string, number> = { '1': 8, '2': 9, u: 10, '?': 1 };

/**
 * Stamps (size and time) of the organizer's and git's own files, taken before
 * and after a shell call. With git, also every changed or new file in the
 * project and the commit checked out; ignored files are not seen.
 */
export function snapshot(project: string, withGit: boolean): Snapshot {
  const snap: Snapshot = {};
  if (withGit) {
    let out = '';
    try {
      out = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
        { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20, windowsHide: true });
    } catch {
      // Not a git project: the organizer's files are still stamped.
    }
    const records = out.split('\0');
    for (let k = 0; k < records.length && k < MAX_GIT_ENTRIES; k++) {
      const fields = records[k].split(' ');
      if (records[k].startsWith('# branch.oid ')) {
        snap.HEAD = fields[2];
      } else if (PATH_FIELD[fields[0]]) {
        const file = fields.slice(PATH_FIELD[fields[0]]).join(' ');
        snap[file] = `${fields[0] === '?' ? '?' : fields[1]} ${stamp(project, file)}`;
        // A rename's record is followed by its old path.
        k += fields[0] === '2' ? 1 : 0;
      }
    }
  }
  for (const file of organizerFiles(project)) {
    snap[file] = stamp(project, file);
  }
  return snap;
}

/** The files whose stamps differ between two snapshots, less those the chat may change. */
export function changedFiles(before: Snapshot, after: Snapshot, mayChange: (file: string) => boolean): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(file => before[file] !== after[file] && !mayChange(file))
    .sort();
}

function stamp(project: string, file: string): string {
  try {
    const s = fs.statSync(path.join(project, file));
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return 'gone';
  }
}

/** The organizer's settings and texts and git's hooks and config, as the guard protects them. */
function organizerFiles(project: string): string[] {
  const out: string[] = [];
  const visit = (file: string) => {
    let entries: string[];
    try {
      entries = fs.readdirSync(path.join(project, file));
    } catch {
      if (fs.existsSync(path.join(project, file))) {
        out.push(file);
      }
      return;
    }
    entries.forEach(name => visit(`${file}/${name}`));
  };
  let claude: string[] = [];
  try {
    claude = fs.readdirSync(path.join(project, '.claude'));
  } catch {
    // No .claude folder yet.
  }
  claude.filter(name => /^settings.*\.json$/i.test(name)).forEach(name => visit(`.claude/${name}`));
  ['.claude/agent-organizer', '.git/hooks', '.git/config'].forEach(visit);
  return out;
}
