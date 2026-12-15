import * as fs from 'fs';
import * as path from 'path';
import { clock, Completed, estimate, heldNow, holdLimit, recordCompleted, Run, runName } from '../runs';
import { ChatLog } from '../transcripts';
import type { HookInput } from './hooks';

/**
 * The Stop hook's hold: while a chat's background run or timer is pending, its
 * turn stays open in waits under the cache's 5 minutes, so the agent host does
 * not release the chat and kill the run (B1c probe: held chats were never
 * released, and saw the run end within one poll).
 */

/** The project's run history, written by this hook, read by the board. */
export const HISTORY_FILE = '.claude/agent-organizer/runs.json';

export interface HoldOptions {
  /** The longest single wait: the turn's next model call must start within the 5-minute cache. */
  waitMs: number;
  pollMs: number;
  /** The clock at the start (tests); it runs on in real time. */
  now?: number;
}

export const HOLD_WAIT: HoldOptions = { waitMs: 240000, pollMs: 5000 };

export function readHistory(project: string): Completed[] {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(project, HISTORY_FILE), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveHistory(project: string, runs: Run[]): Completed[] {
  const before = readHistory(project);
  const after = recordCompleted(before, runs);
  if (after !== before) {
    fs.mkdirSync(path.dirname(path.join(project, HISTORY_FILE)), { recursive: true });
    fs.writeFileSync(path.join(project, HISTORY_FILE), JSON.stringify(after, null, 1));
  }
  return after;
}

/**
 * Waits while the chat's runs and timer are pending, up to one wait. Returns
 * what the chat is told as the hook blocks its stop, or undefined to let the
 * turn end: nothing pending, or the chat stopped by the owner.
 */
export async function hold(input: HookInput, project: string, opts: HoldOptions = HOLD_WAIT): Promise<string | undefined> {
  const log = new ChatLog(input.transcript_path, input.session_id);
  log.update();
  const history = saveHistory(project, log.stats.runs);
  const start = Date.now();
  const now = () => (opts.now ?? start) + Date.now() - start;
  const held = heldNow(log.stats, history, now());
  if (!held.runs.length && !held.wakeup) {
    return undefined;
  }
  for (;;) {
    await new Promise(r => setTimeout(r, opts.pollMs));
    log.update();
    const done = held.runs.find(r => r.endedAt !== undefined);
    if (done) {
      saveHistory(project, log.stats.runs);
      return `${runName(done)} ended (${done.status ?? 'ended'}): read its output${done.outputFile ? `, ${done.outputFile},` : ''} and carry on.`;
    }
    const limit = held.runs.find(r => now() >= holdLimit(r, history));
    if (limit) {
      return `${runName(limit)} passed its hold limit (twice its usual ${estimate(limit, history).minutes} min, at most an hour): `
        + 'read its output; if it hangs, stop it. The organizer no longer keeps this chat awake for it.';
    }
    if (held.wakeup && now() >= held.wakeup.due) {
      // A chat still alive gets the timer's own prompt as well once the turn ends (probe D2).
      return `Your wake-up is due: ${held.wakeup.prompt}\n(The timer may bring this prompt again once; then reply "done already" and end your turn.)`;
    }
    if (Date.now() - start >= opts.waitMs) {
      const run = held.runs[0];
      return run
        ? `${runName(run)} is still running, done about ${clock(run.startedAt + estimate(run, history).minutes * 60000)}; end your turn to keep waiting.`
        : `Your wake-up is due at ${clock(held.wakeup!.due)}; end your turn to keep waiting.`;
    }
  }
}
