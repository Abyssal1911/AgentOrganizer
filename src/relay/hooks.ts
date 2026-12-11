import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detect } from '../classify';
import { JsonlTail } from '../jsonl';
import { ChatLog, promptText } from '../transcripts';
import { checkInLine } from '../turns';
import { guard } from './guard';
import { AgentRole, safePhase, scratchDir } from './phase';

/**
 * The phase relay's hooks, run by Claude Code in the project's VS Code chats
 * (the setup command installs them in .claude/settings.local.json):
 *   pre          PreToolUse: the phase's hard rules (guard.ts) for relay chats.
 *   stop <limit> Stop: a relay chat past the size limit is told, once, to hand over.
 * A relay chat carries a relay tag in its first message, or checked in with
 * one at the start of a reply; the owner's other chats are left alone.
 */

export interface HookInput {
  session_id: string;
  transcript_path: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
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
    if (found?.tagged && found.role !== 'other' && found.step) {
      scan.chat = { role: found.role, phase: found.step };
      break;
    }
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(scanFile, JSON.stringify(scan));
  return scan.chat;
}

/** The reason to block a tool call, or undefined. */
export function preToolUse(input: HookInput, project: string, stateDir = STATE_DIR): string | undefined {
  const chat = relayChat(input.transcript_path, stateDir);
  if (!chat || !input.tool_name) {
    return undefined;
  }
  return guard({
    role: chat.role,
    project,
    scratch: scratchDir(project, safePhase(chat.phase)),
    memory: path.join(path.dirname(input.transcript_path), 'memory'),
    handoff: path.join(project, 'handoff', safePhase(chat.phase)),
  }, input.tool_name, input.tool_input ?? {});
}

/** The instruction to hand over, for a relay chat past the limit that was not told yet. */
export function stop(input: HookInput, limitTokens: number, stateDir = STATE_DIR): string | undefined {
  if (input.stop_hook_active || !relayChat(input.transcript_path, stateDir)) {
    return undefined;
  }
  const log = new ChatLog(input.transcript_path, input.session_id);
  log.update();
  const size = log.stats.contextNow;
  const marker = path.join(stateDir, `told-${input.session_id.replace(/[^\w-]/g, '_')}`);
  if (size <= limitTokens || fs.existsSync(marker)) {
    return undefined;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(marker, '');
  return handoverPrompt(true, size, limitTokens);
}

/** What a chat past the size limit is told: a relay chat hands over itself; any other writes a note for a fresh chat. */
export function handoverPrompt(inRelay: boolean, size: number, limitTokens: number): string {
  const where = `This chat is at ${Math.round(size / 1000)}k tokens, past the ${Math.round(limitTokens / 1000)}k limit. `;
  return inRelay
    ? `${where}Hand over now, as .claude/agent-organizer/relay-protocol.md describes: write your handover note, `
      + 'create your successor, tell every chat you talk to its link, then end your turn.'
    : `${where}Write a handover prompt for a fresh chat that continues your work: the current state, decisions made and why, `
      + 'open items, the exact next action, and the files to read first. Reply with the prompt only, ready to paste into a new chat.';
}

function main(): void {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { raw += d; });
  process.stdin.on('end', () => {
    const [mode, limit] = process.argv.slice(2);
    const input = JSON.parse(raw) as HookInput;
    if (mode === 'pre') {
      const reason = preToolUse(input, process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
      if (reason) {
        // Exit code 2 blocks the call and shows the reason to the chat.
        process.stderr.write(reason);
        process.exitCode = 2;
      }
    } else if (mode === 'stop') {
      const reason = stop(input, Number(limit) || 250000);
      if (reason) {
        process.stdout.write(JSON.stringify({ decision: 'block', reason }));
      }
    }
  });
}

if (require.main === module) {
  main();
}
