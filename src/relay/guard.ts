import * as path from 'path';
import { isInside } from '../paths';
import { AgentRole } from './phase';

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const FORBIDDEN_SUBCOMMANDS = new Set(['push', 'merge', 'rebase', 'clean']);

export interface GuardContext {
  role: AgentRole;
  project: string;
  /** Where throwaway copies go, outside the project. */
  scratch: string;
  /** The project's memory notes, which every role may update. */
  memory: string;
  /** The phase's handoff folder, where the director writes the charter and the auditor its reports. */
  handoff?: string;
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
  if (WRITE_TOOLS.has(toolName)) {
    const target = String(input.file_path ?? input.notebook_path ?? '');
    if (!target) {
      return undefined;
    }
    const file = path.resolve(ctx.project, target);
    if (isInside(file, ctx.project)) {
      return ctx.role === 'developer' || (ctx.handoff && isInside(file, ctx.handoff))
        ? undefined
        : `Blocked by the Agent Organizer: the ${ctx.role} changes nothing in the project. Put throwaway files under ${ctx.scratch}.`;
    }
    if (!isInside(file, ctx.scratch) && !isInside(file, ctx.memory)) {
      return `Blocked by the Agent Organizer: outside the project, write only under ${ctx.scratch}.`;
    }
  }
  return undefined;
}

/** The forbidden git action in a shell command, if any: push, merge, rebase, clean, reset --hard, branch deletion. */
export function forbiddenGit(command: string): string | undefined {
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const words = (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(w => w.replace(/^["']|["']$/g, ''));
    if (!words.length || !/(^|[\\/])git(\.exe)?$/i.test(words[0])) {
      continue;
    }
    let i = 1;
    // Skip git's own options, e.g. git -C path -c key=value push.
    for (; i < words.length && words[i].startsWith('-'); i++) {
      if (words[i] === '-C' || words[i] === '-c') {
        i++;
      }
    }
    const sub = words[i];
    const rest = words.slice(i + 1);
    if (FORBIDDEN_SUBCOMMANDS.has(sub)) {
      return sub;
    }
    if (sub === 'reset' && rest.includes('--hard')) {
      return 'reset --hard';
    }
    if (sub === 'branch' && rest.some(w => w === '-d' || w === '-D' || w === '--delete')) {
      return 'branch deletion';
    }
  }
  return undefined;
}
