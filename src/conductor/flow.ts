import { AgentRole, route } from './protocol';
import { Control, Decision, Delivery, Pending } from './state';

/** The message a reply turns into, waiting for the owner. */
export function pendingFor(id: number, from: AgentRole, reply: string, file: string): Pending {
  const r = route(from, reply);
  return { id, from, to: r.to, newSession: r.newSession, text: r.text, note: r.note, file, phaseDone: r.phaseDone };
}

export type Outcome = { delivery: Delivery } | { end: 'stopped' | 'done' };

/**
 * What the owner's decision does with a pending message. "send" delivers the
 * (possibly edited) text to its recipient, or to another role the owner
 * picks; a message for the owner goes to the director unless the owner picks
 * someone else. A message the owner composed is always from the owner.
 */
export function applyDecision(p: Pending, d: Decision): Outcome {
  if (d.action === 'stop') {
    return { end: 'stopped' };
  }
  if (d.action === 'finish') {
    return { end: 'done' };
  }
  const intended = p.to === 'owner' ? undefined : p.to;
  const to = d.to ?? intended ?? 'director';
  const forwarded = to === intended && !d.composed;
  return {
    delivery: {
      from: forwarded ? p.from : 'owner',
      to,
      text: d.text ?? p.text,
      newSession: d.newSession ?? (forwarded && p.newSession),
      file: forwarded && p.file ? p.file : undefined,
    },
  };
}

/**
 * In auto mode, messages between agents go on without the owner. Questions
 * for the owner, the phase's end and auditor reports always wait, and so do
 * new step prompts when the owner asked to see them.
 */
export function autoApproves(p: Pending, c: Control): boolean {
  return c.autoApprove && p.to !== 'owner' && !(c.pauseAtNewStep && p.newSession);
}
