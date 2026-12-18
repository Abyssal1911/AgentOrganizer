import * as path from 'path';
import { fileURLToPath } from 'url';
import { parseHeader } from '../classify';
import { isInside } from '../paths';
import { AgentRole } from './phase';

export const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
/** The model every relay chat runs on, as transcripts name it: a chat creates chats only while on it, and the board flags a chat that ran another. */
export const RELAY_MODEL = 'claude-opus-5-5';
/** The same model as the Agent tool names it. */
export const AGENT_MODEL = 'opus';

/** Project paths no role writes: the organizer's hooks and texts, and git's own files. */
const PROTECTED = [/^\.claude\/settings[^/]*\.json$/, /^\.claude\/agent-organizer(\/|$)/, /^\.git(\/|$)/];
/** The organizer's state in the scratch folder, which the hooks read, such as the relay stop. */
const STATE_FILE = /^relay-[\w-]*\.json$/i;

/** Words that run the command after them: VAR=x, env, sudo, xargs, and shell keywords. */
const PREFIXES = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'sudo', 'xargs', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
/** Programs that run a command given as text, and the option before it (eval needs none). */
const WRAPPERS: [RegExp, RegExp | undefined][] = [
  [/^(sh|bash|zsh|dash)$/, /^-[a-z]*c[a-z]*$/],
  [/^cmd$/, /^\/[ck]$/i],
  [/^(powershell|pwsh)$/, /^-c(ommand)?$/i],
  [/^eval$/, undefined],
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
  project: string;
  /** Where throwaway copies go, outside the project. */
  scratch: string;
  /** The project's memory notes, which every role may update. */
  memory: string;
  /** The phase's handoff folder, where the director writes the charter and the auditor its reports. */
  handoff: string;
  /** The model the chat's last reply ran on, read from its transcript for create_session calls only. */
  model?: string;
  /** The owner's other project folders, where each role writes as in its own project. */
  projects?: string[];
}

/** True for the relay's model; older transcripts write it with a dot: claude-opus-5.5. */
export function isRelayModel(model: string | undefined): boolean {
  return model?.replace(/\./g, '-') === RELAY_MODEL;
}

/**
 * The hard rules of a phase, checked before every tool call by the relay's
 * hook. Returns the reason to deny the call, or undefined to let it through.
 */
export function guard(ctx: GuardContext, toolName: string, input: Record<string, unknown>): string | undefined {
  if (SHELL_TOOLS.has(toolName)) {
    const git = forbiddenGit(String(input.command ?? ''));
    return git && `Blocked by the Agent Organizer: no git ${git}. The owner does that; ask through the director.`;
  }
  const model = modelBlock(ctx, toolName, input);
  if (model) {
    return model;
  }
  if (ctx.role === 'developer' && /(^|__)create_session$/.test(toolName)
    && [ctx.project, ...ctx.projects ?? []].some(p => inProject(p, input.workspace))
    && !isSuccessor(String(input.prompt ?? ''), ctx.role, ctx.phase)) {
    return 'Blocked by the Agent Organizer: a developer creates a chat only in a throwaway project outside this one, named in its approved plan, '
      + 'or its own successor when it hands over.';
  }
  if (WRITE_TOOLS.has(toolName)) {
    const target = String(input.file_path ?? input.notebook_path ?? '');
    if (!target) {
      return undefined;
    }
    const file = path.resolve(ctx.project, target);
    if (isInside(file, ctx.project)) {
      return projectWrite(ctx, file);
    }
    if (STATE_FILE.test(path.relative(ctx.scratch, file))) {
      return `Blocked by the Agent Organizer: no role writes ${path.basename(file)}, the organizer's state.`;
    }
    if (isInside(file, ctx.scratch) || isInside(file, ctx.memory)) {
      return undefined;
    }
    // The owner's other project folders count as this one (the owner's decision, B2b); the deepest match wins.
    const other = (ctx.projects ?? []).filter(p => isInside(file, p)).sort((a, b) => b.length - a.length)[0];
    return other
      ? projectWrite({ ...ctx, project: other, handoff: path.join(other, path.relative(ctx.project, ctx.handoff)) }, file)
      : `Blocked by the Agent Organizer: outside the project, write only under ${ctx.scratch}.`;
  }
  return undefined;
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
 * Keeps new chats and subagents on the relay's model. A created chat runs its
 * creator's model, and create_session takes the model picker's names, where a
 * name can move the chat to another provider (plan item 0c): so it names none,
 * and the creator must be on the relay's model. A subagent names its model; a
 * fork always runs its parent's model and ignores the argument.
 */
function modelBlock(ctx: GuardContext, toolName: string, input: Record<string, unknown>): string | undefined {
  if (/(^|__)create_session$/.test(toolName)) {
    if (input.model !== undefined) {
      return 'Blocked by the Agent Organizer: name no model. Naming one can move the chat to another provider, where the organizer cannot see it; '
        + 'a created chat runs your model.';
    }
    if (!isRelayModel(ctx.model)) {
      return `Blocked by the Agent Organizer: every relay chat runs on Opus 5.5, but this chat runs on ${ctx.model ?? 'an unknown model'}, `
        + 'and a chat it creates runs the same. Ask the owner to switch this chat to Opus 5.5 in its window, then create the chat again. '
        + 'If the owner has just switched it, create the chat again once now: the check reads your previous call.';
    }
  }
  if (toolName === 'Agent' && input.subagent_type !== 'fork' && input.model !== AGENT_MODEL) {
    return `Blocked by the Agent Organizer: every subagent runs on Opus 5.5. Start it again with model: "${AGENT_MODEL}".`;
  }
  return undefined;
}

/** True when a prompt hands over to the chat's own successor: its header names the chat's phase, and its role on both sides. */
export function isSuccessor(prompt: string, role: AgentRole, phase: string): boolean {
  const header = parseHeader(prompt);
  return header?.phase === phase && header.from === role && header.to === role;
}

/** True when a new chat's workspace is the project: none given, a path or file URI inside it, or the project folder's name. */
function inProject(project: string, workspace: unknown): boolean {
  const text = String(workspace ?? '').trim();
  if (!/[\\/:]/.test(text)) {
    return !text || text.toLowerCase() === path.basename(project).toLowerCase();
  }
  try {
    return isInside(path.resolve(project, text.startsWith('file:') ? fileURLToPath(text) : text), project);
  } catch {
    return true;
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
  return start >= 0 ? forbiddenGit(words.slice(start + 1).join(' ')) : undefined;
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
