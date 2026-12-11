import { AgentRole, route } from './protocol';
import { Decision, Delivery, Pending } from './state';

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
 * someone else.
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
  const forwarded = to === intended;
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
