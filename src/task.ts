/** A card's task line, in characters: less than a sentence. */
export const TASK_MAX = 100;
/** The task's hover: more of the paragraph it came from. */
const FULL_MAX = 300;
/** The headings a prompt states its task under: a step's goal, an audit's subject. */
const TASK_HEADING = /^#+\s*(?:goal|what to audit)\b/i;

/** What a chat was asked to do, from its prompt. */
export interface Task {
  line: string;
  full: string;
}

/**
 * The task a prompt gives: the paragraph under its "Goal" (or "What to audit")
 * heading, else the subject its first heading names after a colon, else the
 * paragraph under its first heading, else its first paragraph; a relay header is
 * skipped. The line is that paragraph's first sentence in plain text,
 * without a "Step X:" opening (the title holds the step).
 */
export function taskOf(text: string): Task | undefined {
  const lines = text.replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').trim().split('\n');
  if (/^\s*\[[^\]]*\]/.test(lines[0])) {
    lines.shift();
  }
  const blocks = lines.join('\n').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const named = blocks.findIndex(b => TASK_HEADING.test(b));
  // Else a title heading that names its subject: "# Audit 2 of phase A1: the way of working".
  const subject = named < 0 ? /^#+\s[^:\n]*:\s*(\S[^\n]*)/.exec(blocks.find(b => /^#+\s/.test(b)) ?? '')?.[1] : undefined;
  const heading = Math.max(named, 0);
  const from = blocks.findIndex((b, i) => i >= heading && /^#+\s/.test(b));
  const block = subject ?? (from < 0 ? blocks.find(isProse) : [blocks[from].split('\n').slice(1).join('\n'), ...blocks.slice(from + 1)].find(isProse));
  if (!block) {
    return undefined;
  }
  const paragraph = plain(block).replace(/^(?:we are starting\s+)?step\s+[A-Z]\d+[a-z]*(?:-[a-z0-9]+)*\b[^:.]{0,40}:\s*/i, '');
  const sentence = (/^.*?[.!?](?=\s|$)/.exec(paragraph)?.[0] ?? paragraph).replace(/[.!?]$/, '');
  if (!sentence) {
    return undefined;
  }
  return { line: clip(sentence[0].toUpperCase() + sentence.slice(1), TASK_MAX), full: clip(paragraph, FULL_MAX) };
}

/** Cut at a word boundary to at most max characters, with "…". */
export function clip(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:(-]+$/, '') + '…';
}

function isProse(block: string): boolean {
  return !!block.trim() && !/^(#|```)/.test(block.trim());
}

/** Markdown to plain text on one line. */
function plain(block: string): string {
  return block
    .split('\n')
    .map(l => l.replace(/^\s*(?:>\s*)?(?:(?:[-+*]|\d+[.)])\s+)?/, ''))
    .join(' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+|\*+|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
