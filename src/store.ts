import * as fs from 'fs';
import * as path from 'path';
import { ChatLog, ChatStats } from './transcripts';

export interface Project {
  /** The transcripts folder. */
  dir: string;
  label: string;
  /** The project folder the chats worked in. */
  path?: string;
  lastAt: number;
}

/** Claude Code's folder name for a project path. */
export function projectSlug(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

const workDirs = new Map<string, string | undefined>();

/** Every project with transcripts, most recently active first. */
export function listProjects(root: string): Project[] {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const projects: Project[] = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const newest = transcripts(dir).sort((a, b) => b.mtime - a.mtime)[0];
    if (!newest) {
      continue;
    }
    if (!workDirs.has(dir)) {
      workDirs.set(dir, workDirOf(newest.file));
    }
    const cwd = workDirs.get(dir);
    projects.push({ dir, label: cwd ? path.basename(cwd) : name, path: cwd, lastAt: newest.mtime });
  }
  return projects.sort((a, b) => b.lastAt - a.lastAt);
}

function transcripts(dir: string): { file: string; mtime: number }[] {
  try {
    return fs.readdirSync(dir)
      .filter(n => n.endsWith('.jsonl'))
      .map(n => {
        const file = path.join(dir, n);
        return { file, mtime: fs.statSync(file).mtimeMs };
      });
  } catch {
    return [];
  }
}

/** The project folder, from the working directory recorded in a transcript. */
function workDirOf(file: string): string | undefined {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(buf.toString('utf8', 0, n))?.[1];
    return cwd ? JSON.parse(`"${cwd}"`) : undefined;
  } finally {
    fs.closeSync(fd);
  }
}

/** The chats of one project, kept up to date by refresh(). */
export class ProjectStore {
  private logs = new Map<string, ChatLog>();

  constructor(readonly dir: string) {}

  /** Reads new transcript lines; returns true when anything changed. */
  refresh(): boolean {
    let changed = false;
    const present = new Set<string>();
    for (const { file } of transcripts(this.dir)) {
      const id = path.basename(file, '.jsonl');
      present.add(id);
      let log = this.logs.get(id);
      if (!log) {
        log = new ChatLog(file, id);
        this.logs.set(id, log);
      }
      changed = log.update() || changed;
    }
    for (const id of this.logs.keys()) {
      if (!present.has(id)) {
        this.logs.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  stats(): ChatStats[] {
    return [...this.logs.values()].map(l => l.stats);
  }

  lastReply(id: string): string | undefined {
    return this.logs.get(id)?.stats.lastReply;
  }
}
