export type Role = 'director' | 'developer' | 'auditor' | 'other';

export const ROLES: Role[] = ['director', 'developer', 'auditor', 'other'];

/** A step code such as Z1, C2b, U1c-fix or U1d-b. */
const STEP = String.raw`[A-Z]\d+[a-z]*(?:-[a-z0-9]+)*`;
const TAG = new RegExp(String.raw`^\s*\[\s*(${STEP})?[\s·|:,-]*(director|developer|auditor)?\s*\]`, 'i');
const STEP_MENTION = new RegExp(String.raw`\b[Ss]tep\s+(${STEP})\b`);
/** "Step Z1: ..." or "We are starting step C1 ..." at the very start. */
const STEP_OPENING = new RegExp(String.raw`^\s*(?:we are starting\s+)?step\s+(${STEP})\b`, 'i');

export interface Detected {
  role: Role;
  step?: string;
}

/**
 * Role and step from a chat's first message. An explicit tag such as
 * "[Z1 developer]" wins; otherwise the owner's usual openings decide.
 */
export function detect(firstPrompt: string): Detected {
  const tag = TAG.exec(firstPrompt);
  if (tag && (tag[1] || tag[2])) {
    return { role: (tag[2]?.toLowerCase() as Role) ?? 'other', step: tag[1] };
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

/** The phase a step belongs to: U1c-fix and U1d belong to U1. */
export function phaseOf(step: string): string {
  return /^[A-Z]\d+/.exec(step)?.[0] ?? step;
}
