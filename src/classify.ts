export type Role = 'director' | 'developer' | 'auditor' | 'other';

export const ROLES: Role[] = ['director', 'developer', 'auditor', 'other'];

/** A step code such as Z1, C2b, U1c-fix or U1d-b. */
const STEP = String.raw`[A-Z]\d+[a-z]*(?:-[a-z0-9]+)*`;
const ROLE = '(director|developer|auditor)';
/** "[Z2 developer]", "[Phase-T0 · auditor]" or a relay header "[Z2 director → developer]": any phase name, then a role. */
const TAG = new RegExp(String.raw`^\s*\[\s*([^\]]*?)[\s·|:,-]*\b${ROLE}\s*(?:(?:→|->)\s*(${ROLE.slice(1, -1)}|owner)\s*)?\]`, 'i');
/** A tag with a step code alone, such as "[Z1]". */
const STEP_TAG = new RegExp(String.raw`^\s*\[\s*(${STEP})\s*\]`);
const STEP_MENTION = new RegExp(String.raw`\b[Ss]tep\s+(${STEP})\b`);
/** "Step Z1: ..." or "We are starting step C1 ..." at the very start. */
const STEP_OPENING = new RegExp(String.raw`^\s*(?:we are starting\s+)?step\s+(${STEP})\b`, 'i');
const REPLY_TO = /^[^\n]*?\]\s*reply-to:\s*(\S+)/;

export interface Detected {
  role: Role;
  step?: string;
  /** The role came from an explicit tag, as relay chats carry. */
  tagged?: boolean;
}

/** The first line of a relay message: "[Z2 developer → director] reply-to: <link>". */
export interface RelayHeader {
  phase: string;
  from: Role;
  to: Role | 'owner';
  replyTo?: string;
}

/**
 * Role and step from a chat's first message. An explicit tag such as
 * "[Z1 developer]" wins; in a relay header the chat is the recipient. Without
 * a tag, the owner's usual openings decide.
 */
export function detect(firstPrompt: string): Detected {
  const header = parseHeader(firstPrompt);
  if (header) {
    return { role: header.to === 'owner' ? header.from : header.to, step: header.phase || undefined, tagged: true };
  }
  const stepTag = STEP_TAG.exec(firstPrompt);
  if (stepTag) {
    return { role: 'other', step: stepTag[1] };
  }
  const head = firstPrompt.slice(0, 400);
  if (/\byou are the director\b|\bdirector\s*\/\s*advisor\b/i.test(head)) {
    return { role: 'director' };
  }
  const opening = STEP_OPENING.exec(head)?.[1];
  if (opening) {
    return { role: 'developer', step: opening };
  }
  const step = STEP_MENTION.exec(head)?.[1];
  if (/\baudit(or)?\b/i.test(head)) {
    return { role: 'auditor', step };
  }
  if (step) {
    return { role: 'developer', step };
  }
  return { role: 'other' };
}

/** A tag at the very start of a message; without an arrow, from and to are the same role. */
export function parseHeader(text: string): RelayHeader | undefined {
  const tag = TAG.exec(text);
  if (!tag) {
    return undefined;
  }
  const from = tag[2].toLowerCase() as Role;
  return {
    phase: phaseName(tag[1]),
    from,
    to: (tag[3]?.toLowerCase() as Role | 'owner' | undefined) ?? from,
    replyTo: REPLY_TO.exec(text)?.[1],
  };
}

/** A phase name as the owner wrote it, without a leading "Phase": "Phase-T0" is T0. */
export function phaseName(raw: string): string {
  const name = raw.trim().replace(/[\s·|:,-]+$/, '');
  const bare = name.replace(/^phase\b[\s_-]*/i, '');
  return bare || name;
}

/** The phase a step belongs to: U1c-fix and U1d belong to U1. */
export function phaseOf(step: string): string {
  return /^[A-Z]\d+/.exec(step)?.[0] ?? phaseName(step);
}
