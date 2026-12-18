import * as fs from 'fs';
import * as path from 'path';
import { CodexThread, codexSources } from './codex';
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

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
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
  /** Each Codex chat's files when its log was opened: a new segment, subagent or archive move opens it again. */
  private codexFiles = new Map<string, string>();

  constructor(readonly dir: string, readonly projectPath = '') {}

  /** Reads new transcript lines, and those of the project's Codex chats; returns true when anything changed. */
  refresh(codex = new Map<string, CodexThread>()): boolean {
    let changed = false;
    const present = new Set<string>();
    for (const t of codex.values()) {
      if (!this.projectPath || !samePath(t.cwd, this.projectPath)) {
        continue;
      }
      present.add(t.id);
      const files = [...t.files, ...t.subagents.map(s => s.file)].join('|');
      let log = this.logs.get(t.id);
      if (!log || this.codexFiles.get(t.id) !== files) {
        log = new ChatLog(codexSources(t), t.id);
        log.stats.archived = t.archived;
        log.stats.codex = true;
        this.logs.set(t.id, log);
        this.codexFiles.set(t.id, files);
        changed = true;
      }
      changed = log.update() || changed;
    }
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
        this.codexFiles.delete(id);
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
