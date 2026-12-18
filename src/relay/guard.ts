import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { headerSteps, parseHeader, stepBase } from '../classify';
import { isInside } from '../paths';
import { AgentRole } from './phase';

export const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/** Project paths no role writes: the organizer's hooks and texts, Codex's hooks and settings, and git's own files. */
const PROTECTED = [/^\.claude\/settings[^/]*\.json$/, /^\.claude\/agent-organizer(\/|$)/, /^\.codex\/(hooks\.json|config\.toml)$/, /^\.git(\/|$)/];
/** The organizer's state in the scratch folder, which the hooks read, such as the relay stop. */
const STATE_FILE = /^relay-[\w-]*\.json$/i;

/** Words that run the command after them: VAR=x, env, sudo, xargs, and shell keywords. */
const PREFIXES = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'sudo', 'xargs', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
/** Programs that run a command given as text, and the option before it (eval, iex and Start-Process need none). */
const WRAPPERS: [RegExp, RegExp | undefined][] = [
  [/^(sh|bash|zsh|dash)$/, /^-[a-z]*c[a-z]*$/],
  [/^cmd$/, /^\/[ck]$/i],
  [/^(powershell|pwsh)$/, /^-c(ommand)?$/i],
  [/^eval$/, undefined],
  // PowerShell's iex and Start-Process, which Codex chats run on Windows.
  [/^(iex|invoke-expression|start-process|saps)$/, undefined],
];
/** Git's own options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
/** Pathspecs that mean the whole working tree. */
const WHOLE_TREE = new Set(['.', './', ':/', ':.', '*', ':/*']);
const has = (args: string[], ...words: string[]) => args.some(w => words.includes(w));
const wholeTree = (args: string[]) => args.some(w => WHOLE_TREE.has(w));

/** The git actions the owner keeps (rule 8): the subcommand, and the arguments that make it forbidden. */
const FORBIDDEN: { sub: string; name?: string; when?: (args: string[]) => boolean }[] = [
  { sub: 'push' },
  { sub: 'pull' },
  { sub: 'merge', when: a => !has(a, '--abort') },
  { sub: 'rebase', when: a => !has(a, '--abort') },
  { sub: 'clean', when: a => !a.some(w => w === '--dry-run' || /^-[a-zA-Z]*n/.test(w)) },
  { sub: 'reset', name: 'reset --hard', when: a => has(a, '--hard') },
  { sub: 'branch', name: 'branch deletion', when: a => a.some(w => w === '--delete' || /^-[a-zA-Z]*[dD]/.test(w)) },
  { sub: 'checkout', name: 'checkout -- .', when: wholeTree },
  { sub: 'restore', name: 'restore .', when: a => wholeTree(a) && (!has(a, '--staged', '-S') || has(a, '--worktree', '-W')) },
];

export interface GuardContext {
  role: AgentRole;
  phase: string;
  /** The chat's own step code or auditor number, if it carries one. */
  step?: string;
  project: string;
  /** Where throwaway copies go, outside the project. */
  scratch: string;
  /** The project's memory notes, which every role may update. */
  memory: string;
  /** The phase's handoff folder, where the director writes the charter and the auditor its reports. */
  handoff: string;
  /** The owner's other project folders, where each role writes as in its own project. */
  projects?: string[];
  /** Where the call runs, if not the project: a Codex shell command's workdir. */
  cwd?: string;
}

/**
 * The hard rules of a phase, checked before every tool call by the relay's
 * hook. Returns the reason to deny the call, or undefined to let it through.
 */
export function guard(ctx: GuardContext, toolName: string, input: Record<string, unknown>): string | undefined {
  if (SHELL_TOOLS.has(toolName)) {
    const command = String(input.command ?? '');
    const git = forbiddenGit(command);
    if (git) {
      return `Blocked by the Agent Organizer: no git ${git}. The owner does that; ask through the director.`;
    }
    // A Codex chat writes files with apply_patch, run as a shell command (measured, B2e2).
    return patchFiles(command).map(f => writeBlock(ctx, path.resolve(ctx.cwd ?? ctx.project, f))).find(Boolean);
  }
  const model = modelBlock(toolName, input);
  if (model) {
    return model;
  }
  if (ctx.role === 'developer' && /(^|__)create_session$/.test(toolName)
    && !inScratch(ctx, input.workspace) && !isSuccessor(String(input.prompt ?? ''), ctx)) {
    return `Blocked by the Agent Organizer: a developer creates a chat only in a throwaway project under ${ctx.scratch}, named in its approved plan, `
      + 'or its own successor when it hands over.';
  }
  if (WRITE_TOOLS.has(toolName)) {
    const target = String(input.file_path ?? input.notebook_path ?? '');
    return target ? writeBlock(ctx, path.resolve(ctx.project, target)) : undefined;
  }
  return undefined;
}

/** The files an apply_patch command adds, updates, deletes or moves to; none for any other command. */
function patchFiles(command: string): string[] {
  return command.includes('*** Begin Patch')
    ? [...command.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm)].map(m => m[1])
    : [];
}

/** The reason a role may not write this file, or undefined. */
function writeBlock(ctx: GuardContext, file: string): string | undefined {
  // The owner's other project folders count as this one (the owner's decision, B2b); the deepest match wins, inside this project too.
  const home = [ctx.project, ...ctx.projects ?? []].filter(p => isInside(file, p)).sort((a, b) => b.length - a.length)[0];
  if (home !== undefined && isInside(home, ctx.project)) {
    return projectWrite(inFolder(ctx, home), file);
  }
  if (STATE_FILE.test(path.relative(ctx.scratch, file))) {
    return `Blocked by the Agent Organizer: no role writes ${path.basename(file)}, the organizer's state.`;
  }
  if (isInside(file, ctx.scratch) || isInside(file, ctx.memory)) {
    return undefined;
  }
  return home !== undefined
    ? projectWrite(inFolder(ctx, home), file)
    : `Blocked by the Agent Organizer: outside the project, write only under ${ctx.scratch}.`;
}

/** The context for a write in a project folder: its own handoff/<phase>/. */
function inFolder(ctx: GuardContext, folder: string): GuardContext {
  return folder === ctx.project ? ctx : { ...ctx, project: folder, handoff: path.join(folder, path.relative(ctx.project, ctx.handoff)) };
}

/** The in-project rules for a write inside ctx.project: no role writes a protected file, the director and auditor only their phase's handoff. */
function projectWrite(ctx: GuardContext, file: string): string | undefined {
  if (isProtected(ctx, file)) {
    return `Blocked by the Agent Organizer: no role writes ${path.relative(ctx.project, file)} (the organizer's hooks and texts, git's files, other phases' handoff).`;
  }
  return ctx.role === 'developer' || isInside(file, ctx.handoff)
    ? undefined
    : `Blocked by the Agent Organizer: the ${ctx.role} changes nothing in the project. Put throwaway files under ${ctx.scratch}.`;
}

/**
 * Keeps new chats and subagents on their chat's model, so a phase runs on its
 * director's. A created chat runs its creator's model, and create_session
 * takes the model picker's names, where a name can move the chat to another
 * provider (plan item 0c). A subagent naming no model runs its chat's exact
 * model, and an alias picks its family's default version (measured, B2d); a
 * fork always runs its parent's model and ignores the argument.
 */
function modelBlock(toolName: string, input: Record<string, unknown>): string | undefined {
  if (/(^|__)create_session$/.test(toolName) && input.model !== undefined) {
    return 'Blocked by the Agent Organizer: name no model. Naming one can move the chat to another provider, where the organizer cannot see it; '
      + 'a created chat runs your model.';
  }
  if (toolName === 'Agent' && input.subagent_type !== 'fork' && input.model !== undefined) {
    return 'Blocked by the Agent Organizer: name no model. A subagent with none runs your chat\'s model; start it again without one.';
  }
  return undefined;
}

/**
 * True when a prompt hands over to the chat's own successor: its header names the chat's phase, its role on both
 * sides, and the chat's own step code or auditor number on both sides ("-quick" aside); a director carries none.
 */
export function isSuccessor(prompt: string, chat: { role: AgentRole; phase: string; step?: string }): boolean {
  const header = parseHeader(prompt);
  const own = stepBase(chat.step ?? '');
  return header?.phase.toLowerCase() === chat.phase.toLowerCase() && header.from === chat.role && header.to === chat.role
    && Object.values(headerSteps(prompt) ?? {}).every(s => stepBase(s ?? '') === own);
}

/**
 * True when a new chat's workspace is in the scratch folder, by its real path: a junction, an 8.3 name or \\?\ resolve
 * to the folder they name, and an admin share stays a share, outside it (measured, B2f). None given is the project.
 */
function inScratch(ctx: GuardContext, workspace: unknown): boolean {
  const text = String(workspace ?? '').trim();
  try {
    return !!text && isInside(realPath(path.resolve(ctx.project, text.startsWith('file:') ? fileURLToPath(text) : text)), realPath(ctx.scratch));
  } catch {
    return false;
  }
}

/** A path with links and short names resolved, through its nearest existing folder for one not made yet. */
function realPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(realPath(parent), path.basename(file));
  }
}

/** True for a project file no role writes; the handoff folders of other phases count too. */
export function isProtected(ctx: Pick<GuardContext, 'project' | 'handoff'>, file: string): boolean {
  const rel = path.relative(ctx.project.toLowerCase(), file.toLowerCase()).replace(/\\/g, '/');
  return PROTECTED.some(p => p.test(rel)) || (/^handoff\/./.test(rel) && !isInside(file, ctx.handoff));
}

/**
 * The forbidden git action in a shell command, if any. Reads the usual forms a
 * chat types: chains, subshells, $( ) and backticks, VAR=x and env prefixes,
 * sh/bash/cmd/powershell -c, git's own options and -c aliases. Aliases in git
 * config, variables and scripts are left to rule 8.
 */
export function forbiddenGit(command: string): string | undefined {
  for (const m of command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) {
    const inner = forbiddenGit(m[1] ?? m[2]);
    if (inner) {
      return inner;
    }
  }
  for (const words of commands(command)) {
    let i = 0;
    while (i < words.length - 1 && (PREFIXES.has(words[i]) || /^\w+=/.test(words[i]) || (i > 0 && words[i].startsWith('-')))) {
      i++;
    }
    const program = path.basename(words[i].replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '');
    const wrapper = WRAPPERS.find(([name]) => name.test(program));
    const found = wrapper ? wrapped(words, i, wrapper[1]) : program === 'git' ? forbiddenGitArgs(words.slice(i + 1)) : undefined;
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** The forbidden git action in the command a wrapper such as sh -c runs. */
function wrapped(words: string[], at: number, flag: RegExp | undefined): string | undefined {
  const start = flag ? words.findIndex((w, k) => k > at && flag.test(w)) : at;
  // Start-Process -FilePath git names the program after an option.
  const rest = words.slice(start + 1).filter((w, k) => k > 0 || !/^-file(path|name)$/i.test(w));
  return start >= 0 ? forbiddenGit(rest.join(' ')) : undefined;
}

function forbiddenGitArgs(args: string[]): string | undefined {
  const aliases = new Map<string, string[]>();
  let i = 0;
  // Skip git's own options, e.g. git -C path -c key=value push, and note -c aliases.
  for (; i < args.length && args[i].startsWith('-'); i++) {
    if (GIT_VALUE_OPTIONS.has(args[i])) {
      const value = args[++i] ?? '';
      const alias = args[i - 1] === '-c' && /^alias\.([^=]+)=(.*)$/.exec(value);
      if (alias) {
        aliases.set(alias[1], alias[2].split(/\s+/));
      }
    }
  }
  const [sub, ...rest] = [...(aliases.get(args[i]) ?? [args[i]]), ...args.slice(i + 1)];
  const rule = FORBIDDEN.find(r => r.sub === sub && (!r.when || r.when(rest)));
  return rule && (rule.name ?? rule.sub);
}

/** The simple commands in a shell line, split outside quotes on ; & | ( ) { } newlines and backticks; quotes are removed. */
function commands(line: string): string[][] {
  const out: string[][] = [[]];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) {
      out[out.length - 1].push(word);
      word = undefined;
    }
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' || c === "'") {
      const close = line.indexOf(c, i + 1);
      const end = close < 0 ? line.length : close;
      word = (word ?? '') + line.slice(i + 1, end);
      i = end;
    } else if (/[;&|(){}`\n]/.test(c)) {
      endWord();
      out.push([]);
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word ?? '') + c;
    }
  }
  endWord();
  return out.filter(words => words.length);
}
