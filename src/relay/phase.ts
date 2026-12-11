import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { phaseOf } from '../classify';

/** The roles of a phase relay. */
export type AgentRole = 'director' | 'developer' | 'auditor';

/** The folder of a phase, under handoff/ and the scratch folder: Z2b and U1c-fix use their phase's Z2 and U1. */
export function phaseFolder(phase: string): string {
  return phaseOf(phase).replace(/[^A-Za-z0-9_.-]/g, '-');
}

/** Where agents put throwaway copies and probes, outside the project. */
export function scratchDir(project: string, phase: string): string {
  return path.join(os.tmpdir(), 'agent-organizer', path.basename(project), phase);
}

/** Keeps handoff/ out of git status without touching the project's .gitignore. */
export function excludeHandoffFromGit(project: string): void {
  const exclude = path.join(project, '.git', 'info', 'exclude');
  if (!fs.existsSync(path.dirname(exclude))) {
    return;
  }
  const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  if (!/^\/?handoff\/?$/m.test(current)) {
    fs.appendFileSync(exclude, `${current.endsWith('\n') || !current ? '' : '\n'}/handoff/\n`);
  }
}
