import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detect, parseHeader } from '../classify';
import { JsonlTail } from '../jsonl';
import { isInside } from '../paths';
import { ChatLog, promptText } from '../transcripts';
import { checkInLine } from '../turns';
import { changedFiles, snapshot, Snapshot } from './changes';
import { exemptionLine, readExempt, SIZE_STEP } from './exempt';
import { guard, GuardContext, isProtected, isSuccessor, SHELL_TOOLS, WRITE_TOOLS } from './guard';
import { AgentRole, phaseFolder, readStop, scratchDir } from './phase';

/**
 * The phase relay's hooks, run by Claude Code in the project's VS Code chats
 * (the setup command installs them in .claude/settings.local.json):
 *   pre          PreToolUse: the phase's hard rules (guard.ts) for relay chats, an exempt
 *                chat's statement line, and a snapshot before each shell call (changes.ts).
 *   post         PostToolUse: tells the chat what its shell call changed that
 *                its role may not change, and an exempt chat's size to it and the director.
 *   stop <limit> <cap>  Stop: a relay chat past the size limit is told, once, to hand over;
 *                a chat the director exempted is not, up to the hard cap: past it every
 *                relay chat is told, and may then only hand over.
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
  stop_hook_active?: boolean;
}

export interface RelayChat {
  role: AgentRole;
  phase: string;
}

/** How far a transcript was searched for its tag, kept between hook runs. */
interface Scan {
  offset: number;
  sawPrompt: boolean;
  chat?: RelayChat;
}

const STATE_DIR = path.join(os.tmpdir(), 'agent-organizer', 'hooks');
/** Snapshots kept for shell calls whose post hook has not run; older ones are removed. */
const MAX_SNAPSHOTS = 20;
/** Changed files named in a report; the rest are counted. */
const MAX_NAMED = 10;
/** The agent host's tools that message or create chats, whatever server prefix they carry. */
const CHAT_TOOLS = /(^|__)(send_message|create_session)$/;
/** The hard cap when the Stop hook's command names none (before v0.8.1): past it a chat hands over, exempt or not. */
const DEFAULT_CAP = 500000;
/** What a chat past the hard cap still needs to hand over. */
const HANDOVER_TOOLS = /^(Read|Grep|Glob|ToolSearch)$|(^|__)(send_message|create_session|get_current_session)$/;

/**
 * The chat's relay role and phase: from the tag in its first message, or the
 * tag it checked in with. Each run reads only what was added since the last.
 */
export function relayChat(transcript: string, stateDir = STATE_DIR): RelayChat | undefined {
  const scanFile = path.join(stateDir, `scan-${createHash('sha1').update(transcript).digest('hex')}.json`);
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
  for (const r of new JsonlTail(transcript).parse(text)) {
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
      scan.chat = { role: found.role, phase: found.phase };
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
    project,
    scratch: scratchDir(project, phaseFolder(chat.phase)),
    memory: path.join(path.dirname(input.transcript_path), 'memory'),
    handoff: path.join(project, 'handoff', phaseFolder(chat.phase)),
  };
}

/** The reason to block a tool call, or undefined. A shell call that goes ahead gets a snapshot for postToolUse. */
export function preToolUse(input: HookInput, project: string, stateDir = STATE_DIR): string | undefined {
  const chat = relayChat(input.transcript_path, stateDir);
  if (!chat || !input.tool_name) {
    return undefined;
  }
  const stopped = chat.role === 'director' && CHAT_TOOLS.test(input.tool_name) ? readStop(project, chat.phase) : undefined;
  if (stopped) {
    return `Blocked by the Agent Organizer: ${stopped.reason} The relay is stopped for the owner: stop for the owner as `
      + '.claude/agent-organizer/relay-protocol.md says. The owner resumes the relay from the Agent Organizer board.';
  }
  const ctx = guardContext(chat, input, project);
  if (/(^|__)create_session$/.test(input.tool_name)) {
    // Claude Code saves this call only after the hook, so this reads the previous call's model.
    const log = new ChatLog(input.transcript_path, input.session_id);
    log.update();
    ctx.model = log.stats.model;
  }
  const reason = capBlock(chat, input, project, stateDir) ?? statementBlock(chat, input, project) ?? guard(ctx, input.tool_name, input.tool_input ?? {});
  if (!reason && SHELL_TOOLS.has(input.tool_name)) {
    saveSnapshot(stateDir, snapshotFile(input, stateDir), snapshot(project, chat.role !== 'developer'));
  }
  return reason;
}

/** Blocks an exempt chat's message to the director without its statement line, so it adds the line and sends again, in the same turn. */
function statementBlock(chat: RelayChat, input: HookInput, project: string): string | undefined {
  const text = String(input.tool_input?.message ?? '');
  const line = exemptionLine(text);
  if (chat.role !== 'developer' || !/(^|__)send_message$/.test(input.tool_name ?? '') || parseHeader(text)?.to !== 'director'
    || line === 'still needed' || line === 'can hand over' || !readExempt(project, chat.phase)[input.session_id]) {
    return undefined;
  }
  return 'Blocked by the Agent Organizer: this chat holds a context exemption, so each message to the director carries one line, alone on its line: '
    + '"Context exemption: still needed" or "Context exemption: can hand over" (.claude/agent-organizer/relay-protocol.md). Add it and send it again.';
}

/** What the chat is told after a tool call: that the relay stopped (once), and what its shell call changed. */
export function postToolUse(input: HookInput, project: string, stateDir = STATE_DIR): string | undefined {
  const chat = relayChat(input.transcript_path, stateDir);
  if (!chat) {
    return undefined;
  }
  const parts = [
    stopNotice(chat, input, project, stateDir),
    sizeNotice(chat, input, project, stateDir),
    SHELL_TOOLS.has(input.tool_name ?? '') ? shellReport(chat, input, project, stateDir) : undefined,
  ].filter(Boolean);
  // Claude Code may label this notice a hook error although the call went through.
  return parts.length ? ['Agent Organizer notice, not a failed call:', ...parts].join('\n\n') : undefined;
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

/** An exempt chat's size, told to the director and to the chat itself once per new size step. */
function sizeNotice(chat: RelayChat, input: HookInput, project: string, stateDir: string): string | undefined {
  const lines: string[] = [];
  for (const [id, e] of Object.entries(readExempt(project, chat.phase))) {
    const marker = path.join(stateDir, `told-size-${`${input.session_id}-${id}`.replace(/[^\w-]/g, '_')}-${e.step}`);
    if (e.step > 0 && (chat.role === 'director' || id === input.session_id) && !fs.existsSync(marker)) {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(marker, '');
      lines.push(`Agent Organizer: ${id === input.session_id ? 'This chat' : e.title} holds a context exemption and is past ${e.step * SIZE_STEP / 1000}k tokens `
        + '(Claude Code summarises a chat on its own when its context window fills: measured near 967k on 1M-token models).');
    }
  }
  return lines.length ? lines.join('\n') : undefined;
}

/**
 * What a shell call changed that its chat's role may not change, told to the
 * chat: the organizer's and git's files for every role; for the director and
 * auditor, also the project outside its handoff folder. Another chat working
 * at the same time shows up too, so the report says how to tell.
 */
function shellReport(chat: RelayChat, input: HookInput, project: string, stateDir: string): string | undefined {
  const file = snapshotFile(input, stateDir);
  let before: Snapshot;
  try {
    before = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
  } catch {
    return undefined;
  }
  const ctx = guardContext(chat, input, project);
  const changed = changedFiles(before, snapshot(project, chat.role !== 'developer'), f => isInside(path.join(project, f), ctx.handoff));
  if (!changed.length) {
    return undefined;
  }
  const named = changed.slice(0, MAX_NAMED).join(', ') + (changed.length > MAX_NAMED ? ` and ${changed.length - MAX_NAMED} more` : '');
  const rule = changed.some(f => f !== 'HEAD' && isProtected(ctx, path.join(project, f)))
    ? "no role changes the organizer's hooks and texts or git's files"
    : `the ${chat.role} changes nothing in the project outside handoff/${phaseFolder(chat.phase)}/`;
  return `Agent Organizer, for your information: while your last shell call ran, these changed in the project: ${named}. `
    + 'Another chat (the developer, for example) may have changed them; if your call did not, ignore this. '
    + `If it did: ${rule}, so tell the ${chat.role === 'director' ? 'owner' : 'director'} what changed.`;
}

function snapshotFile(input: HookInput, stateDir: string): string {
  return path.join(stateDir, `snap-${(input.tool_use_id || input.session_id).replace(/[^\w-]/g, '_')}.json`);
}

/** Saves a snapshot, and removes the oldest when post hooks never ran for them. */
function saveSnapshot(stateDir: string, file: string, snap: Snapshot): void {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(snap));
  const others = fs.readdirSync(stateDir)
    .filter(name => name.startsWith('snap-') && path.join(stateDir, name) !== file)
    .map(name => ({ name, time: fs.statSync(path.join(stateDir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const old of others.slice(MAX_SNAPSHOTS - 1)) {
    fs.rmSync(path.join(stateDir, old.name), { force: true });
  }
}

/**
 * The instruction to hand over, for a relay chat past the limit that was not
 * told yet. A chat the director exempted is not told, up to the hard cap.
 */
export function stop(input: HookInput, limitTokens: number, project: string, stateDir = STATE_DIR, capTokens = DEFAULT_CAP): string | undefined {
  const chat = input.stop_hook_active ? undefined : relayChat(input.transcript_path, stateDir);
  if (!chat) {
    return undefined;
  }
  const log = new ChatLog(input.transcript_path, input.session_id);
  log.update();
  const size = log.stats.contextNow;
  const capped = size > capTokens;
  const marker = capped ? capMarker(input, stateDir) : path.join(stateDir, `told-${input.session_id.replace(/[^\w-]/g, '_')}`);
  if (!capped) {
    // Back under the cap (summarised, say): the block lifts, and past the cap again the chat is told again.
    fs.rmSync(capMarker(input, stateDir), { force: true });
  }
  if (!capped && readExempt(project, chat.phase)[input.session_id]) {
    // Told again once the director ends the exemption.
    fs.rmSync(marker, { force: true });
    return undefined;
  }
  if (size <= limitTokens || fs.existsSync(marker)) {
    return undefined;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(marker, '');
  // A turn that created its own successor has handed over already; any other chat it created does not count.
  const turn = log.stats.busy.at(-1)?.from ?? 0;
  return log.stats.relay.some(m => m.kind === 'create' && m.at >= turn && isSuccessor(m.text, chat.role, chat.phase)) ? undefined : handoverPrompt(true, size, capped ? capTokens : limitTokens, capped);
}

/** Written when a chat is told it is past the hard cap; from then on only a hand-over goes through. */
function capMarker(input: HookInput, stateDir: string): string {
  return path.join(stateDir, `told-cap-${input.session_id.replace(/[^\w-]/g, '_')}`);
}

/** Blocks a capped chat's call that a hand-over does not need: it may read, write its note under the phase's handoff folder, and use the chat tools. */
function capBlock(chat: RelayChat, input: HookInput, project: string, stateDir: string): string | undefined {
  const tool = input.tool_name ?? '';
  const target = String(input.tool_input?.file_path ?? '');
  const handoff = path.join(project, 'handoff', phaseFolder(chat.phase));
  if (!fs.existsSync(capMarker(input, stateDir)) || HANDOVER_TOOLS.test(tool) || (WRITE_TOOLS.has(tool) && target && isInside(path.resolve(project, target), handoff))) {
    return undefined;
  }
  return 'Blocked by the Agent Organizer: this chat is past the hard cap on its size and must hand over, context exemption or not. '
    + `Until it has, it may only read, write its handover note under handoff/${phaseFolder(chat.phase)}/, and use the chat tools `
    + 'to create its successor and tell the chats it talks to, as .claude/agent-organizer/relay-protocol.md describes; then end your turn.';
}

/** What a chat past the size limit is told: a relay chat hands over itself; any other writes a note for a fresh chat. */
export function handoverPrompt(inRelay: boolean, size: number, limitTokens: number, cap = false): string {
  const where = `This chat is at ${Math.round(size / 1000)}k tokens, past the ${Math.round(limitTokens / 1000)}k `
    + `${cap ? 'hard cap, which holds with a context exemption too' : 'limit'}. `;
  return inRelay
    ? `${where}Hand over now. 1) Write a handover note as handoff/<phase>/handover-<role>-<n>.md, the next free number: `
      + 'the state, decisions and why, open items, the exact next action, and the files to read (point to them; do not retell them). '
      + '2) Create your successor with create_session: your title plus " (2)", " (3)" and so on, relationship "independent", '
      + 'workspace this project folder, worktree false, no model; its prompt starts with "[<phase> <role> → <role>] reply-to: <your link>" '
      + '(your step code after each role, if you carry one), then "You continue as the <role>; read .claude/agent-organizer/<role>.md, '
      + 'phase-rules.md and relay-protocol.md (an auditor: auditor.md and phase-rules.md), then the charter and <your note>". '
      + '3) Then tell every chat you talk to the new link, with the usual header. 4) Then end your turn and send nothing more.'
    : `${where}Write a handover prompt for a fresh chat that continues your work: the current state, decisions made and why, `
      + 'open items, the exact next action, and the files to read first. Reply with the prompt only, ready to paste into a new chat.';
}

function main(): void {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { raw += d; });
  process.stdin.on('end', () => {
    const [mode, limit, cap] = process.argv.slice(2);
    const input = JSON.parse(raw) as HookInput;
    if (mode === 'pre') {
      const reason = preToolUse(input, process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
      if (reason) {
        // Exit code 2 blocks the call and shows the reason to the chat.
        process.stderr.write(reason);
        process.exitCode = 2;
      }
    } else if (mode === 'post') {
      const reason = postToolUse(input, process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
      if (reason) {
        process.stdout.write(JSON.stringify({ decision: 'block', reason }));
      }
    } else if (mode === 'stop') {
      const reason = stop(input, Number(limit) || 250000, process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd(), STATE_DIR, Number(cap) || DEFAULT_CAP);
      if (reason) {
        process.stdout.write(JSON.stringify({ decision: 'block', reason }));
      }
    }
  });
}

if (require.main === module) {
  main();
}
