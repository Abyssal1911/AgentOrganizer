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

/** The extension's temp folder, written into each set-up project: VS Code runs Codex and its hooks with TEMP set to a fresh sandbox folder (B2i). */
export const TEMP_FILE = '.claude/agent-organizer/lib/temp.json';

/** The temp folder the extension and every chat's hooks share; this process's own when the file is missing or broken. */
export function tempFolder(project: string): string {
  try {
    const folder = JSON.parse(fs.readFileSync(path.join(project, TEMP_FILE), 'utf8'));
    return typeof folder === 'string' && folder ? folder : os.tmpdir();
  } catch {
    return os.tmpdir();
  }
}

/** Where agents put throwaway copies and probes, outside the project. */
export function scratchDir(project: string, phase: string): string {
  return path.join(tempFolder(project), 'agent-organizer', path.basename(project), phase);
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

/** Why the relay of a phase is stopped for the owner, written by the extension for the hooks. */
export interface RelayStop {
  step: string;
  reason: string;
}

/** In the phase's scratch folder, where the hooks of every chat of the phase find it. */
export function stopFile(project: string, phase: string): string {
  return path.join(scratchDir(project, phaseFolder(phase)), 'relay-stop.json');
}

export function readStop(project: string, phase: string): RelayStop | undefined {
  try {
    return JSON.parse(fs.readFileSync(stopFile(project, phase), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Records a stop, keeping the first reason while the same step stays stopped; undefined lifts it. */
export function writeStop(project: string, phase: string, stop: RelayStop | undefined): void {
  const file = stopFile(project, phase);
  if (!stop) {
    fs.rmSync(file, { force: true });
  } else if (readStop(project, phase)?.step !== stop.step) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(stop));
  }
}

/** The owner's project folders, written by the extension into each set-up project for its hooks. */
export const PROJECTS_FILE = '.claude/agent-organizer/lib/projects.json';

/** The project folders a project's relay chats may write in; none when the file is missing or broken. */
export function readProjects(project: string): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(project, PROJECTS_FILE), 'utf8'));
    return Array.isArray(list) ? list.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return [];
  }
}
