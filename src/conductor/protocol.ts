import * as os from 'os';
import * as path from 'path';

export type AgentRole = 'director' | 'developer' | 'auditor';
export type Recipient = AgentRole | 'owner';

export interface Route {
  to: Recipient;
  /** Start a fresh session for the recipient (a new step for the developer). */
  newSession: boolean;
  /** The text delivered to the recipient. */
  text: string;
  /** The director's commentary for the owner, written above the routing line. */
  note: string;
  phaseDone: boolean;
}

const ROUTE_LINE = /^@@(TO\s+(new-developer|developer|owner|auditor)|PHASE-DONE)\s*$/gim;

/**
 * Where a reply goes next. The developer always answers the director and the
 * auditor always reports to the owner; the director picks with its last
 * routing line. A director reply without one goes to the owner.
 */
export function route(from: AgentRole, reply: string): Route {
  if (from === 'developer') {
    return { to: 'director', newSession: false, text: reply, note: '', phaseDone: false };
  }
  if (from === 'auditor') {
    return { to: 'owner', newSession: false, text: reply, note: '', phaseDone: false };
  }
  const lines = [...reply.matchAll(ROUTE_LINE)];
  const last = lines[lines.length - 1];
  if (!last) {
    return { to: 'owner', newSession: false, text: reply, note: 'The director gave no routing line.', phaseDone: false };
  }
  const note = reply.slice(0, last.index).trim();
  const text = reply.slice(last.index + last[0].length).trim();
  const target = last[2]?.toLowerCase();
  if (!target) {
    return { to: 'owner', newSession: false, text, note, phaseDone: true };
  }
  return {
    to: target === 'new-developer' ? 'developer' : target as Recipient,
    newSession: target === 'new-developer',
    text,
    note,
    phaseDone: false,
  };
}

/** Where agents put throwaway copies and probes, outside the project. */
export function scratchDir(project: string, phase: string): string {
  return path.join(os.tmpdir(), 'agent-organizer', path.basename(project), phase);
}

const COMMON = (phase: string, project: string) => `
The Agent Organizer conductor runs this phase. The director, developer and
auditor each work in their own session and never see each other's chats; the
conductor passes messages and the owner approves each one. Every message is
also saved under handoff/${phase}/ in the project.

Hard rules the conductor enforces (a blocked call tells you why):
- No git push, merge, rebase, reset --hard, clean, or branch deletion. Commits
  are fine where the project's rules allow them; the owner merges.
- Throwaway copies, probes and worktrees go under ${scratchDir(project, phase)}
  and nowhere else outside the project.
- Never open game or editor windows; the owner does all visual testing.`;

const DIRECTOR = `
You are the director. You review the developer's plans and reports, answer
its technical questions, and write step prompts. You are a reviewer, not the
mechanic: when something fails, ask the developer for the measured cause and
options, then judge them. Change nothing in the project.

Decide technical questions yourself (code structure, tests, pass marks,
measurements). Send to the owner anything about what the user sees or how
the product behaves, anything you are unsure of, and every eye test. Write
answers to lettered questions in words, never letters alone.

End every reply with exactly one routing line on its own line, followed by
the message for that recipient. Everything above the line is your short
commentary for the owner; everything below it is delivered as written.
  @@TO developer       the current developer session
  @@TO new-developer   a fresh developer session (start of a new step; the
                       message must be the full step prompt)
  @@TO owner           a question or decision for the owner, or an eye test
  @@TO auditor         ask for an audit; say what to check
  @@PHASE-DONE         the phase is complete; a short summary follows`;

const DEVELOPER = `
You are the developer. You build one approved step at a time. Messages come
from the director; your replies go back to the director. Post a change plan
and wait for approval before changing project files; stop and report when a
check fails or the plan does not work. End with a short report: what was
done, check results, anything that needs a decision.`;

const AUDITOR = `
You are the auditor. Check the phase's work against its plan: read the
handoff/ files and use git log and git diff, not whole chats. Say plainly
whether the work is sound, what is over-built or missing, and whether the
director and developer are working well together. Change nothing in the
project. Your report goes to the owner.`;

const ROLE_TEXT: Record<AgentRole, string> = { director: DIRECTOR, developer: DEVELOPER, auditor: AUDITOR };

/**
 * The opening of every new session. The tag on the first line lets the
 * organizer place the session on its board.
 */
export function sessionOpening(role: AgentRole, phase: string, project: string, roleFile: string, handover: string): string {
  const parts = [`[${phase} ${role}]`, ROLE_TEXT[role].trim(), COMMON(phase, project).trim()];
  if (roleFile.trim()) {
    parts.push(`The owner's notes for the ${role}:\n${roleFile.trim()}`);
  }
  if (handover.trim()) {
    parts.push(`You continue from an earlier ${role} session. Its handover note:\n${handover.trim()}`);
  }
  return parts.join('\n\n');
}

export function phaseOpening(phase: string, brief: string): string {
  return `Phase ${phase} starts. The owner's brief:\n${brief.trim()}\n\n`
    + 'Read what you need, then write the prompt for the first step and send it with @@TO new-developer.';
}

export function handoverRequest(role: AgentRole, contextTokens: number): string {
  return `Your session has reached ${Math.round(contextTokens / 1000)}k tokens and is being replaced by a fresh ${role} session. `
    + 'Write a handover note for it: the current state, decisions made and why, open items, the exact next action, '
    + 'and which files to read. Reply with the note only.';
}

/** Between a new session's opening instructions and its first message. */
export const MESSAGE_SEPARATOR = '\n\n=== MESSAGE ===\n\n';

/** How a message is framed for its recipient. */
export function framed(from: Recipient, text: string, file?: string): string {
  const source = from === 'owner' ? 'The owner' : `The ${from}`;
  return `${source} writes${file ? ` (saved as ${file})` : ''}:\n\n${text}`;
}
