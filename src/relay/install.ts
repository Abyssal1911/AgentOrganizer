import * as fs from 'fs';
import * as path from 'path';

/**
 * What "Set up project for phase relay" puts into a project, without the UI:
 * the templates, the hook scripts, the hooks in .claude/settings.local.json,
 * and the project rules that conflict with delegated approval.
 */

/** Template files and where they go in the project. */
export const TEMPLATE_FILES: { from: string; to: string }[] = ['phase-rules.md', 'relay-protocol.md', 'director.md', 'developer.md', 'auditor.md', 'charter.md']
  .map(name => ({ from: name, to: `.claude/agent-organizer/${name}` }));

/** Where the organizer's own files live in a project. */
export const ORGANIZER_DIR = '.claude/agent-organizer';
const LIB_DIR = `${ORGANIZER_DIR}/lib`;
const HOOK_MARK = 'agent-organizer';
/** The tools the hard rules look at. */
const GUARDED_TOOLS = 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit';
const SHELL_HOOK_TOOLS = 'Bash|PowerShell';

export interface FileChange {
  /** Relative to the project, with forward slashes. */
  file: string;
  content: string;
  /** new: absent; same: identical; changed: differs from what is there. */
  state: 'new' | 'same' | 'changed';
}

/** The template files, compared with what the project has. */
export function templateChanges(templatesDir: string, project: string): FileChange[] {
  return TEMPLATE_FILES.map(t => change(project, t.to, fs.readFileSync(path.join(templatesDir, t.from), 'utf8')));
}

/**
 * The hook script and every compiled module it requires, as files under the
 * project's lib folder, laid out as in out/src so the requires still resolve.
 */
export function hookLibrary(srcRoot: string, project: string): FileChange[] {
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
  changes.push(change(project, `${LIB_DIR}/package.json`, '{ "type": "commonjs" }\n'));
  return changes;
}

/** The hook commands for a project; forward slashes work in every shell Claude Code uses. */
export function hookCommands(project: string, limitTokens: number): { pre: string; post: string; stop: string } {
  const script = path.join(project, LIB_DIR, 'relay', 'hooks.js').replace(/\\/g, '/');
  return { pre: `node "${script}" pre`, post: `node "${script}" post`, stop: `node "${script}" stop ${limitTokens}` };
}

/**
 * The settings with the relay's hooks in place of any earlier ones of the
 * organizer; everything else is kept as it was.
 */
export function withHooks(settings: Record<string, any>, commands: ReturnType<typeof hookCommands>): Record<string, any> {
  const hooks: Record<string, any[]> = { ...(settings.hooks ?? {}) };
  const ours = (entry: any) => (entry?.hooks ?? []).some((h: any) => String(h?.command ?? '').includes(HOOK_MARK));
  const add = (event: string, entry: object) => {
    hooks[event] = [...(hooks[event] ?? []).filter(e => !ours(e)), entry];
  };
  add('PreToolUse', { matcher: GUARDED_TOOLS, hooks: [{ type: 'command', command: commands.pre }] });
  add('PostToolUse', { matcher: SHELL_HOOK_TOOLS, hooks: [{ type: 'command', command: commands.post }] });
  add('Stop', { hooks: [{ type: 'command', command: commands.stop }] });
  return { ...settings, hooks };
}

/** A line in the project's rules that makes the developer wait for the owner's own approval. */
export interface Conflict {
  file: string;
  line: number;
  text: string;
}

/** Wording that makes the developer wait for the owner's own approval; a phrase may wrap across lines. */
const APPROVAL_GATE = [
  /\bwait(?:s|ing)?\s+for\s+(?:[\w'’]+\s+){0,4}["“'`]?approv/gi,
  /\bapproval[- ](?:before[- ]changes|gate)\b/gi,
  /\buntil\s+(?:the\s+owner|I)\s+(?:say|write|answer|repl)\w*\s+["“'`]?approved/gi,
];

/** Lines in the given files that a relay's delegated approval would contradict, one entry per line. */
export function approvalConflicts(files: string[], relativeTo: string): Conflict[] {
  const out: Conflict[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    const hits = new Set<number>();
    for (const re of APPROVAL_GATE) {
      for (const m of text.matchAll(re)) {
        hits.add(text.slice(0, m.index).split('\n').length);
      }
    }
    for (const line of [...hits].sort((a, b) => a - b)) {
      out.push({ file: displayPath(file, relativeTo), line, text: lines[line - 1].trim() });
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

/** Writes the files, creating folders as needed. */
export function writeChanges(project: string, changes: FileChange[]): void {
  for (const c of changes) {
    const target = path.join(project, c.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, c.content);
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
