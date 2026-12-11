import * as fs from 'fs';
import * as path from 'path';
import { ChatLog, ChatStats } from './transcripts';

export interface Project {
  /** The project folder, as the owner listed it. */
  path: string;
  /** Its transcripts folder. */
  dir: string;
  label: string;
}

/** Claude Code's folder name for a project path. */
export function projectSlug(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

/** The project folders the owner listed in the settings, in their order. */
export function listedProjects(root: string, folders: string[]): Project[] {
  const seen = new Set<string>();
  const out: Project[] = [];
  for (const folder of folders.map(f => f.trim().replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '')).filter(Boolean)) {
    const dir = path.join(root, projectSlug(folder));
    if (!seen.has(dir.toLowerCase())) {
      seen.add(dir.toLowerCase());
      out.push({ path: folder, dir, label: path.basename(folder) });
    }
  }
  return out;
}

function transcripts(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')).map(n => path.join(dir, n));
  } catch {
    return [];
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
    for (const file of transcripts(this.dir)) {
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
