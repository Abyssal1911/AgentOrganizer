import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { detect, headerSteps, parseHeader } from '../classify';
import { codexCwd, codexRows, codexTagRow } from '../codex';
import { JsonlTail } from '../jsonl';
import { ChatLog, promptText } from '../transcripts';
import { checkInLine } from '../turns';
import { guard, GuardContext, isSuccessor } from './guard';
import { hold, HOLD_WAIT, HoldOptions } from './hold';
import { DEFAULT_LIMITS, HandoverLimits, limitFor, REMIND_TOKENS } from './limits';
import { AgentRole, phaseFolder, readProjects, readStop, scratchDir, tempFolder } from './phase';

/**
 * The phase relay's hooks, run by Claude Code in the project's VS Code chats
 * (the setup command installs them in .claude/settings.local.json), and by Codex
 * with the word codex after the mode (in .codex/hooks.json):
 *   pre          PreToolUse: the phase's hard rules (guard.ts) for relay chats.
 *   post         PostToolUse: tells each chat, once, that the relay stopped for the owner.
 *   stop director=<n> developer=<n> auditor=<n>  Stop: a relay chat past its role's
 *                hand-over limit is told to hand over, and again at each further 100k;
 *                first, a relay chat with a background run or timer pending is held awake (hold.ts);
 *                a Codex chat is not: it has no background notice to wait for.
 * A relay chat carries a relay tag in its first message, or checked in with
 * one at the start of a reply; the owner's other chats are left alone.
 */

export interface HookInput {
  session_id: string;
  transcript_path: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  /** A Codex chat: its transcript is its rollout. Set from the hook command, not by Codex. */
  codex?: boolean;
}

export interface RelayChat {
  role: AgentRole;
  phase: string;
  /** The chat's own step code or auditor number, if it carries one. */
  step?: string;
}

/** How far a transcript was searched for its tag, kept between hook runs. */
interface Scan {
  offset: number;
  sawPrompt: boolean;
  chat?: RelayChat;
}

/** The agent host's tools that message or create chats, whatever server prefix they carry. */
const CHAT_TOOLS = /(^|__)(send_message|create_session)$/;
/**
 * The chat's relay role and phase: from the tag in its first message, or the
 * tag it checked in with. Each run reads only what was added since the last.
 */
export function relayChat(transcript: string, stateDir: string, codex = false): RelayChat | undefined {
  // "scan2": chats saved before 0.9.11 have no step code, which the successor check needs.
  const scanFile = path.join(stateDir, `scan2-${createHash('sha1').update(transcript).digest('hex')}.json`);
  let scan: Scan = { offset: 0, sawPrompt: false };
  try {
    scan = JSON.parse(fs.readFileSync(scanFile, 'utf8'));
  } catch {
    // First run for this chat.
  }
  if (scan.chat) {
    return scan.chat;
  }
  let text: string;
  try {
    const size = fs.statSync(transcript).size;
    if (size < scan.offset) {
      scan = { offset: 0, sawPrompt: false };
    }
    const fd = fs.openSync(transcript, 'r');
    try {
      const buf = Buffer.alloc(size - scan.offset);
      fs.readSync(fd, buf, 0, buf.length, scan.offset);
      // Whole lines only; a line still being written is read next time.
      const end = buf.lastIndexOf(0x0a) + 1;
      text = buf.toString('utf8', 0, end);
      scan.offset += end;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const rows = new JsonlTail(transcript).parse(text);
  for (const r of codex ? rows.map(codexTagRow) : rows) {
    if (r.isSidechain) {
      continue;
    }
    let tag = '';
    if (r.type === 'user' && !scan.sawPrompt) {
      tag = promptText(r.message?.content);
      scan.sawPrompt = !!tag;
    } else if (r.type === 'assistant' && scan.sawPrompt) {
      tag = checkInLine(r.message?.content);
    }
    const found = tag ? detect(tag) : undefined;
    if (found?.tagged && found.role !== 'other' && found.phase) {
      const steps = headerSteps(tag);
      const step = parseHeader(tag)?.to === 'owner' ? steps?.from : steps?.to;
      scan.chat = { role: found.role, phase: found.phase, ...(step ? { step } : {}) };
      break;
    }
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(scanFile, JSON.stringify(scan));
  return scan.chat;
}

function guardContext(chat: RelayChat, input: HookInput, project: string): GuardContext {
  return {
    role: chat.role,
    phase: chat.phase,
    step: chat.step,
    project,
    scratch: scratchDir(project, phaseFolder(chat.phase)),
    // A Codex chat has no Claude memory folder; beside its rollout is not one.
    memory: input.codex ? scratchDir(project, phaseFolder(chat.phase)) : path.join(path.dirname(input.transcript_path), 'memory'),
    handoff: path.join(project, 'handoff', phaseFolder(chat.phase)),
    projects: readProjects(project),
    cwd: input.codex ? input.cwd : undefined,
  };
}

/** The reason to block a tool call, or undefined. */
export function preToolUse(input: HookInput, project: string, stateDir: string): string | undefined {
  const chat = relayChat(input.transcript_path, stateDir, input.codex);
  if (!chat || !input.tool_name) {
    return undefined;
  }
  const stopped = chat.role === 'director' && CHAT_TOOLS.test(input.tool_name) ? readStop(project, chat.phase) : undefined;
  if (stopped) {
    return `Blocked by the Agent Organizer: ${stopped.reason} The relay is stopped for the owner: stop for the owner as `
      + '.claude/agent-organizer/relay-protocol.md says. The owner resumes the relay from the Agent Organizer board.';
  }
  return guard(guardContext(chat, input, project), input.tool_name, input.tool_input ?? {});
}

/** What the chat is told after a tool call: that the relay stopped (once). */
export function postToolUse(input: HookInput, project: string, stateDir: string): string | undefined {
  const chat = relayChat(input.transcript_path, stateDir, input.codex);
  if (!chat) {
    return undefined;
  }
  const notice = stopNotice(chat, input, project, stateDir);
  // Claude Code may label this notice a hook error although the call went through.
  return notice ? `Agent Organizer notice, not a failed call:\n\n${notice}` : undefined;
}

/** The relay stopped for the owner (a time or cost cap): told once to each chat of the phase. */
function stopNotice(chat: RelayChat, input: HookInput, project: string, stateDir: string): string | undefined {
  const stopped = readStop(project, chat.phase);
  if (!stopped) {
    return undefined;
  }
  const key = createHash('sha1').update(JSON.stringify(stopped)).digest('hex').slice(0, 12);
  const marker = path.join(stateDir, `told-stop-${input.session_id.replace(/[^\w-]/g, '_')}-${key}`);
  if (fs.existsSync(marker)) {
    return undefined;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(marker, '');
  const what = chat.role === 'director'
    ? 'Stop for the owner as .claude/agent-organizer/relay-protocol.md says; the owner resumes the relay from the Agent Organizer board.'
    : 'Stop work now, report where you are to the director, and end your turn.';
  return `Agent Organizer: ${stopped.reason} The relay is stopped for the owner. ${what}`;
}

/**
 * The instruction to hand over, for a relay chat past its role's limit: told
 * once, then again at each further 100k. Its told-file holds the last step it
 * was told; back under the limit (summarised, say), the file goes.
 */
export function stop(input: HookInput, limits: HandoverLimits, stateDir: string): string | undefined {
  const chat = relayChat(input.transcript_path, stateDir, input.codex);
  if (!chat) {
    return undefined;
  }
  const log = input.codex
    ? new ChatLog([{ file: input.transcript_path, reader: () => codexRows(input.session_id) }], input.session_id)
    : new ChatLog(input.transcript_path, input.session_id);
  log.update();
  const size = log.stats.contextNow;
  const limit = limitFor(limits, chat.role);
  const told = path.join(stateDir, `told-${input.session_id.replace(/[^\w-]/g, '_')}`);
  if (size <= limit) {
    fs.rmSync(told, { force: true });
    return undefined;
  }
  const step = Math.floor((size - limit) / REMIND_TOKENS);
  // A file from before v0.9 is empty: told once, at the limit.
  if (fs.existsSync(told) && Number(fs.readFileSync(told, 'utf8')) >= step) {
    return undefined;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(told, String(step));
  // A turn that created its own successor has handed over already; any other chat it created does not count.
  const turn = log.stats.busy.at(-1)?.from ?? 0;
  return log.stats.relay.some(m => m.kind === 'create' && m.at >= turn && isSuccessor(m.text, chat)) ? undefined : handoverPrompt(true, size, limit, chat.role);
}

/** Only relay chats are held; the owner's own chats behave as before (owner's answer, B1c). */
export async function holdRelayChat(input: HookInput, project: string, opts: HoldOptions, stateDir: string): Promise<string | undefined> {
  return relayChat(input.transcript_path, stateDir, input.codex) ? hold(input, project, opts) : undefined;
}

/**
 * What a chat past the size limit is told: a relay chat hands over itself; any other writes a note for a fresh chat.
 * The owner opens a director's successor: a chat three creations deep cannot create chats (spawn depth 3, B1).
 */
export function handoverPrompt(inRelay: boolean, size: number, limitTokens: number, role?: string): string {
  const where = `This chat is at ${Math.round(size / 1000)}k tokens, past the ${Math.round(limitTokens / 1000)}k limit. `;
  const note = (who: string) => `${where}Hand over now. 1) Write a handover note as handoff/<phase>/handover-${who}-<n>.md, the next free number: `
    + 'the state, decisions and why, open items, the exact next action, and the files to read (point to them; do not retell them). ';
  if (inRelay && role === 'director') {
    return note('director') + '2) Ask the owner to open your successor (a chat three creations deep cannot create chats): in your own chat, '
      + 'the line "[<phase> director → owner]", then the prompt to paste into a new chat: "[<phase> director → director] reply-to: <your link>", '
      + 'then "You continue as the director; read .claude/agent-organizer/director.md, phase-rules.md and relay-protocol.md, then the charter '
      + 'and <your note>; then tell <each chat you talk to, with its link> your new link". 3) Then end your turn and send nothing more.';
  }
  return inRelay
    ? note('<role>')
      + '2) Create your successor with create_session: your title plus " (2)", " (3)" and so on, relationship "independent", '
      + 'workspace this project folder, worktree false, no model; its prompt starts with "[<phase> <role> → <role>] reply-to: <your link>" '
      + '(your step code after each role, if you carry one), then "You continue as the <role>; read .claude/agent-organizer/<role>.md, '
      + 'phase-rules.md and relay-protocol.md (an auditor: auditor.md and phase-rules.md), then the charter and <your note>". '
      + '3) Then tell every chat you talk to the new link, with the usual header. 4) Then end your turn and send nothing more.'
    : `${where}Write a handover prompt for a fresh chat that continues your work: the current state, decisions made and why, `
      + 'open items, the exact next action, and the files to read first. Reply with the prompt only, ready to paste into a new chat.';
}

/** The limits a Stop command names ("director=150000 ..."); a missing one, or a command from before v0.9 ("250000 500000"), gets the default. */
function limitArgs(args: string[]): HandoverLimits {
  const limits = { ...DEFAULT_LIMITS };
  for (const [, role, n] of args.join(' ').matchAll(/\b(director|developer|auditor)=(\d+)/g)) {
    limits[role as keyof HandoverLimits] = Number(n);
  }
  return limits;
}

function main(): void {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { raw += d; });
  process.stdin.on('end', async () => {
    const [mode, ...rest] = process.argv.slice(2);
    const codex = rest[0] === 'codex';
    const args = codex ? rest.slice(1) : rest;
    const input: HookInput = { ...JSON.parse(raw), codex };
    // A Codex hook's cwd is the command's workdir; the chat's folder is in its rollout.
    const project = (codex ? codexCwd(input.transcript_path) : process.env.CLAUDE_PROJECT_DIR) || input.cwd || process.cwd();
    // In the temp folder the extension shares, which a Codex chat's TEMP is not (B2i).
    const state = path.join(tempFolder(project), 'agent-organizer', 'hooks');
    if (mode === 'pre') {
      const reason = preToolUse(input, project, state);
      if (reason && codex) {
        // Codex on Windows runs the hook in PowerShell, which turns exit code 2 into 1: the call would go through (B2e2).
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
      } else if (reason) {
        // Exit code 2 blocks the call and shows the reason to the chat.
        process.stderr.write(reason);
        process.exitCode = 2;
      }
    } else if (mode === 'post') {
      const reason = postToolUse(input, project, state);
      if (reason) {
        // In Codex a block would replace the call's output; context is added beside it (B2e2).
        process.stdout.write(JSON.stringify(codex ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reason } } : { decision: 'block', reason }));
      }
    } else if (mode === 'stop') {
      const held = codex ? undefined : await holdRelayChat(input, project, HOLD_WAIT, state);
      const reason = held ? `Agent Organizer: ${held}` : stop(input, limitArgs(args), state);
      if (reason) {
        process.stdout.write(JSON.stringify({ decision: 'block', reason }));
      }
    }
  });
}

if (require.main === module) {
  main();
}
