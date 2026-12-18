import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { HandoverLimits } from './limits';
import { PROJECTS_FILE, TEMP_FILE } from './phase';

/**
 * What "Set up project for phase relay" puts into a project, without the UI:
 * the templates, the hook scripts, the hooks in .claude/settings.local.json and .codex/hooks.json,
 * and the project rules that conflict with delegated approval.
 */

/** Template files and where they go in the project. */
export const TEMPLATE_FILES: { from: string; to: string }[] = ['phase-rules.md', 'relay-protocol.md', 'director.md', 'developer.md', 'auditor.md', 'charter.md']
  .map(name => ({ from: name, to: `.claude/agent-organizer/${name}` }));

/** Where the organizer's own files live in a project. */
export const ORGANIZER_DIR = '.claude/agent-organizer';
const LIB_DIR = `${ORGANIZER_DIR}/lib`;
const HOOK_MARK = 'agent-organizer';
/** Where the setup installs the hooks. */
export const SETTINGS_FILE = '.claude/settings.local.json';
/** Where the setup installs a Codex chat's hooks; Codex runs a trusted folder's own (B2a probe). */
export const CODEX_HOOKS_FILE = '.codex/hooks.json';
/** The tools the hooks look at: the hard rules, a stopped relay (the agent host's chat tools), and the model of subagents. */
const HOOKED_TOOLS = 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit|Agent|mcp__.*__send_message|mcp__.*__create_session';
/** The same in Codex, which names its shell and apply_patch Bash and the agent host's tools by bare name (B2e2). */
const CODEX_HOOKED_TOOLS = 'Bash|(mcp__.*__)?send_message|(mcp__.*__)?create_session';

export interface FileChange {
  /** Relative to the project, with forward slashes. */
  file: string;
  content: string;
  /** new: absent; same: identical; changed: differs from what is there. */
  state: 'new' | 'same' | 'changed';
}

/**
 * The template files, compared with what the project has. The owner's
 * settings for the step cap and steps per run go into the charter template.
 */
export function templateChanges(templatesDir: string, project: string, defaults?: { stepHours: number; stepsPerRun: number }): FileChange[] {
  return TEMPLATE_FILES.map(t => {
    let text = fs.readFileSync(path.join(templatesDir, t.from), 'utf8');
    if (defaults && t.from === 'charter.md') {
      text = text.replace(/^Steps per run: \d+$/m, `Steps per run: ${defaults.stepsPerRun}`)
        .replace(/^- Time cap per step: [\d.]+ hours$/m, `- Time cap per step: ${defaults.stepHours} hours`);
    }
    return change(project, t.to, text);
  });
}

/**
 * The hook script and every compiled module it requires, as files under the
 * project's lib folder, laid out as in out/src so the requires still resolve,
 * the owner's project folders, where its relay chats may write, and the temp folder they share.
 */
export function hookLibrary(srcRoot: string, project: string, folders: string[] = []): FileChange[] {
  const files = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) {
      return;
    }
    files.add(file);
    const code = fs.readFileSync(file, 'utf8');
    for (const m of code.matchAll(/require\("(\.{1,2}\/[^"]+)"\)/g)) {
      visit(path.resolve(path.dirname(file), m[1]) + '.js');
    }
  };
  visit(path.join(srcRoot, 'relay', 'hooks.js'));
  const changes = [...files].map(f => change(project, `${LIB_DIR}/${path.relative(srcRoot, f).replace(/\\/g, '/')}`, fs.readFileSync(f, 'utf8')));
  // CommonJS even inside a project whose package.json says "type": "module".
  changes.push(change(project, `${LIB_DIR}/package.json`, '{ "type": "commonjs" }\n'), ...projectLists(project, folders));
  return changes;
}

/** The hook commands for a project, a Codex chat's marked codex; forward slashes work in every shell Claude Code and Codex use. */
export function hookCommands(project: string, limits: HandoverLimits, codex = false): { pre: string; post: string; stop: string } {
  const run = `node "${path.join(project, LIB_DIR, 'relay', 'hooks.js').replace(/\\/g, '/')}"`;
  const flag = codex ? ' codex' : '';
  return { pre: `${run} pre${flag}`, post: `${run} post${flag}`, stop: `${run} stop${flag} ${Object.entries(limits).map(([role, n]) => `${role}=${n}`).join(' ')}` };
}

/** A settings hook entry the organizer installed. */
function ours(entry: any): boolean {
  return (entry?.hooks ?? []).some((h: any) => String(h?.command ?? '').includes(HOOK_MARK));
}

/**
 * The settings with the relay's hooks in place of any earlier ones of the
 * organizer; everything else is kept as it was.
 */
export function withHooks(settings: Record<string, any>, commands: ReturnType<typeof hookCommands>, codex = false): Record<string, any> {
  const tools = codex ? CODEX_HOOKED_TOOLS : HOOKED_TOOLS;
  const hooks: Record<string, any[]> = { ...(settings.hooks ?? {}) };
  const add = (event: string, entry: object) => {
    hooks[event] = [...(hooks[event] ?? []).filter(e => !ours(e)), entry];
  };
  add('PreToolUse', { matcher: tools, hooks: [{ type: 'command', command: commands.pre }] });
  add('PostToolUse', { matcher: tools, hooks: [{ type: 'command', command: commands.post }] });
  // The hold waits up to 240 s (hold.ts): the timeout sits above it.
  add('Stop', { hooks: [{ type: 'command', command: commands.stop, timeout: 300 }] });
  return { ...settings, hooks };
}

/** Whether a set-up project's hooks run, and run the extension's current code. */
export interface HookHealth {
  /** none: not set up for the relay; missing: the hooks cannot run; stale: they run older code or settings. */
  state: 'none' | 'ok' | 'missing' | 'stale';
  text: string;
}

/**
 * Compares the project's hook scripts and settings with what the setup would
 * write now. A hook that fails to start lets every call through without a
 * word to the owner, so the board shows this instead.
 */
export function hookHealth(srcRoot: string, project: string, limits: HandoverLimits, folders: string[] = []): HookHealth {
  if (!fs.existsSync(path.join(project, ORGANIZER_DIR))) {
    return { state: 'none', text: '' };
  }
  let settings: Record<string, any>;
  try {
    settings = JSON.parse(fs.readFileSync(path.join(project, SETTINGS_FILE), 'utf8'));
  } catch {
    return { state: 'missing', text: `Hooks missing: ${SETTINGS_FILE} is absent or not valid JSON. Run "Update relay files".` };
  }
  const installed = Object.values(settings.hooks ?? {}).flat().some(ours);
  if (!installed || !fs.existsSync(path.join(project, LIB_DIR, 'relay', 'hooks.js'))) {
    return { state: 'missing', text: 'Hooks missing: the relay\'s rules are not enforced. Run "Update relay files".' };
  }
  // A project set up before v0.9.9 has no Codex hooks: stale, so the owner updates it.
  const codex = readJson(path.join(project, CODEX_HOOKS_FILE)) ?? {};
  const stale = hookLibrary(srcRoot, project, folders).some(c => c.state !== 'same')
    || JSON.stringify(withHooks(settings, hookCommands(project, limits))) !== JSON.stringify(settings)
    || JSON.stringify(withHooks(codex, hookCommands(project, limits, true), true)) !== JSON.stringify(codex);
  return stale
    ? { state: 'stale', text: 'Hooks out of date: they run an older version of the organizer\'s rules. Run "Update relay files".' }
    : { state: 'ok', text: 'Hooks up to date.' };
}

/**
 * A line in the project's rules or memory notes that a relay contradicts.
 * approval: it makes the developer wait for the owner's own approval;
 * role: it gives the owner a job the relay's chats do (deciding, opening chats, carrying messages).
 */
export interface Conflict {
  kind: 'approval' | 'role';
  file: string;
  line: number;
  text: string;
}

/** The wording of each kind of conflict; a phrase may wrap across lines. */
const CONFLICTS: Record<Conflict['kind'], RegExp[]> = {
  approval: [
    /\bwait(?:s|ing)?\s+for\s+(?:[\w'’]+\s+){0,4}["“'`]?approv/gi,
    /\bapproval[- ](?:before[- ]changes|gate)\b/gi,
    /\buntil\s+(?:the\s+owner|I)\s+(?:say|write|answer|repl)\w*\s+["“'`]?approved/gi,
  ],
  role: [
    /\b(?:all|every)\s+(?:[\w-]+\s+){0,2}decisions?\s+goe?s?\s+through\s+(?:the\s+)?(?:owner|user|me)\b/gi,
    /\b(?:start|open|paste\s+\w+\s+into)\s+a\s+(?:fresh|new)\s+(?:[\w/-]+\s+){0,2}chat\b/gi,
    /\bas\s+pasted\b/gi,
  ],
};

/** Lines in the given files that a relay contradicts, one entry per line; an approval gate wins over a role. */
export function ruleConflicts(files: string[], relativeTo: string): Conflict[] {
  const out: Conflict[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    const hits = new Map<number, Conflict['kind']>();
    for (const kind of ['approval', 'role'] as const) {
      for (const re of CONFLICTS[kind]) {
        for (const m of text.matchAll(re)) {
          const line = text.slice(0, m.index).split('\n').length;
          hits.set(line, hits.get(line) ?? kind);
        }
      }
    }
    for (const [line, kind] of [...hits].sort((a, b) => a[0] - b[0])) {
      out.push({ kind, file: displayPath(file, relativeTo), line, text: lines[line - 1].trim() });
    }
  }
  return out;
}

/** The project's rule files and memory notes, where an approval gate would be written. */
export function ruleFiles(project: string, memoryDir: string): string[] {
  const notes = (() => {
    try {
      return fs.readdirSync(memoryDir).filter(n => n.endsWith('.md')).map(n => path.join(memoryDir, n));
    } catch {
      return [];
    }
  })();
  return [
    path.join(project, 'CLAUDE.md'),
    path.join(project, 'CLAUDE.local.md'),
    path.join(project, '.claude', 'CLAUDE.md'),
    ...notes,
  ];
}

/**
 * Gives every set-up project among the given ones the owner's current folder
 * list and temp folder; a project the list just dropped is among them, so its chats lose the
 * dropped folders too. A failed write shows on the board as stale hooks.
 */
export function writeProjectLists(folders: string[], projects: string[]): void {
  for (const project of new Set(projects)) {
    if (fs.existsSync(path.join(project, LIB_DIR, 'relay', 'hooks.js'))) {
      try {
        writeChanges(project, projectLists(project, folders));
      } catch {
        // Left to the board's hook check.
      }
    }
  }
}

function projectLists(project: string, folders: string[]): FileChange[] {
  return [change(project, PROJECTS_FILE, JSON.stringify(folders, null, 2) + '\n'), change(project, TEMP_FILE, JSON.stringify(os.tmpdir()) + '\n')];
}

/** Writes the files, creating folders as needed. */
export function writeChanges(project: string, changes: FileChange[]): void {
  for (const c of changes) {
    const target = path.join(project, c.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, c.content);
  }
}

function readJson(file: string): Record<string, any> | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function change(project: string, file: string, content: string): FileChange {
  let current: string | undefined;
  try {
    current = fs.readFileSync(path.join(project, file), 'utf8');
  } catch {
    current = undefined;
  }
  return { file, content, state: current === undefined ? 'new' : current === content ? 'same' : 'changed' };
}

function displayPath(file: string, relativeTo: string): string {
  const rel = path.relative(relativeTo, file);
  return (rel.startsWith('..') || path.isAbsolute(rel) ? file : rel).replace(/\\/g, '/');
}
