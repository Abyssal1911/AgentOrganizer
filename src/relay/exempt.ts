import * as fs from 'fs';
import * as path from 'path';
import type { ChatCard } from '../board';
import type { RelayMessage } from './messages';
import { phaseFolder, scratchDir } from './phase';
import type { RelayEntry } from './view';

/**
 * A context exemption: the director lets a developer work past the hand-over
 * limit. Only a line in the director's own message grants or ends it; the
 * developer states in each message to the director whether it still needs it.
 */
const LINE = /^\s*Context exemption:\s*(granted|ended|still needed|can hand over)\s*$/im;

export type Statement = 'still needed' | 'can hand over';

/** The size step at which the director and the exempt chat are told its size. */
export const SIZE_STEP = 100000;

export interface Exemption {
  since: number;
  /** In the developer's latest message to the director since the grant: null when that message has none. */
  statement?: Statement | null;
}

/** In the file the hooks read: the card's title, and its size in whole size steps (it changes the file only once per step). */
export interface ExemptState extends Exemption {
  title: string;
  step: number;
}

/** The exemption line of a message, alone on its line. */
export function exemptionLine(text: string): string | undefined {
  return LINE.exec(text)?.[1].toLowerCase();
}

/** Marks each developer the director exempted, with its latest statement. */
export function exemptions(cards: ChatCard[], entries: RelayEntry[]): void {
  for (const card of cards) {
    let exempt: Exemption | undefined;
    for (const e of entries.filter(e => !e.message.cancelled)) {
      const line = exemptionLine(e.message.text);
      if (e.to.id === card.id && card.role === 'developer' && e.from.id && e.from.role === 'director' && (line === 'granted' || line === 'ended')) {
        exempt = line === 'granted' ? exempt ?? { since: e.message.at } : undefined;
      } else if (exempt && e.from.id === card.id && e.to.role === 'director') {
        exempt.statement = line === 'still needed' || line === 'can hand over' ? line : null;
      }
    }
    card.exempt = exempt;
  }
}

export function exemptState(cards: ChatCard[]): Record<string, ExemptState> {
  return Object.fromEntries(cards.flatMap(c => c.exempt ? [[c.id, { ...c.exempt, title: c.title, step: Math.floor(c.contextNow / SIZE_STEP) }]] : []));
}

/** The statement of the latest message to the director since `from`: null when that message has none, undefined when none was sent. */
export function turnStatement(sent: RelayMessage[], from: number): string | null | undefined {
  const last = sent.filter(m => m.at >= from && !m.cancelled && m.header?.to === 'director').at(-1);
  return last && (exemptionLine(last.text) ?? null);
}

/** Per phase, in its scratch folder, written by the extension for the Stop hook: the exempt chats by transcript id. */
export function exemptFile(project: string, phase: string): string {
  return path.join(scratchDir(project, phaseFolder(phase)), 'relay-exempt.json');
}

export function readExempt(project: string, phase: string): Record<string, ExemptState> {
  try {
    return JSON.parse(fs.readFileSync(exemptFile(project, phase), 'utf8'));
  } catch {
    return {};
  }
}

/** Writes the phase's exemptions when the file says otherwise, so a changed file is put back; none removes it. */
export function writeExempt(project: string, phase: string, exempt: Record<string, ExemptState>): void {
  const file = exemptFile(project, phase);
  const text = JSON.stringify(exempt);
  if (text === '{}') {
    fs.rmSync(file, { force: true });
  } else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
