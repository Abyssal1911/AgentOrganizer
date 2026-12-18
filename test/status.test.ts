import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatCard, PhaseGroup } from '../src/board';
import { countText, directorModels, eventsOf, EventTracker } from '../src/events';
import { card as baseCard } from './helpers';

// The Board view's script, which also exports for Node.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { statusOf, hiddenFromStrip, STATUSES, STALL_MS } = require('../../media/status.js');

const now = Date.parse('2026-12-11T12:00:00Z');
const min = 60 * 1000;
const LIMIT = 250000;
const LIMITS = { director: 150000, developer: LIMIT, auditor: LIMIT };

const card = (id: string, extra: Partial<ChatCard> = {}) => baseCard(id, { lastAt: now - min, ...extra });

test('the strip puts each chat in one group, most urgent first', () => {
  assert.deepEqual(STATUSES.map((s: { key: string }) => s.key), ['waiting', 'noreply', 'handover', 'working', 'stalled', 'idle']);
  assert.equal(statusOf(card('a', { waitingForOwner: true, contextNow: LIMIT, turnOpen: true }), now, LIMITS), 'waiting');
  assert.equal(statusOf(card('b', { contextNow: LIMIT, turnOpen: true }), now, LIMITS), 'handover');
  assert.equal(statusOf(card('c', { contextNow: LIMIT - 1, turnOpen: true }), now, LIMITS), 'working');
  assert.equal(statusOf(card('d'), now, LIMITS), 'idle');
  // Each role hands over at its own limit: a director at 150k, a developer or an auditor at 250k; a chat outside a role at the developer's.
  for (const [role, at] of [['director', 150000], ['developer', LIMIT], ['auditor', LIMIT], ['other', LIMIT]] as const) {
    assert.equal(statusOf(card(role, { role, contextNow: at - 1 }), now, LIMITS), 'idle', role);
    assert.equal(statusOf(card(role, { role, contextNow: at }), now, LIMITS), 'handover', role);
    assert.equal(eventsOf('Game', card(role, { role, contextNow: at - 1 }), LIMITS, now).length, 0, role);
    assert.match(eventsOf('Game', card(role, { role, contextNow: at }), LIMITS, now)[0]?.text ?? '', /past the size limit/, role);
  }
});

test('a turn is stalled only after 10 minutes with no new line', () => {
  assert.equal(STALL_MS, 10 * min);
  assert.equal(statusOf(card('a', { turnOpen: true, lastAt: now - STALL_MS }), now, LIMITS), 'working');
  assert.equal(statusOf(card('b', { turnOpen: true, lastAt: now - STALL_MS - 1 }), now, LIMITS), 'stalled');
});

test('a chat removed from the strip stays off it until it does something new', () => {
  const hidden = { a: now - min };
  assert.equal(hiddenFromStrip(card('a'), hidden), true);
  assert.equal(hiddenFromStrip(card('a', { lastAt: now }), hidden), false);
  assert.equal(hiddenFromStrip(card('b'), hidden), false);
  assert.equal(hiddenFromStrip(card('constructor'), hidden), false);
});

test('a chat removed while working comes back when it turns "Stalled?"; one removed while stalled stays off (B1 Audit 1)', () => {
  const working = card('a', { turnOpen: true, lastAt: now - STALL_MS - min });
  assert.equal(hiddenFromStrip(working, { a: { lastAt: working.lastAt, at: now - STALL_MS } }, now), false, 'removed while working, stalled now');
  assert.equal(hiddenFromStrip(working, { a: { lastAt: working.lastAt, at: now - min } }, now), true, 'removed while already stalled');
  assert.equal(hiddenFromStrip(card('b', { lastAt: now - STALL_MS - min }), { b: { lastAt: now - STALL_MS - min, at: now - STALL_MS } }, now), true, 'idle, not stalled');
  assert.equal(hiddenFromStrip(working, { a: working.lastAt! }, now), true, 'saved before 0.9.11: no removal time');
});

test('the notifier raises one event per new fact, and again when a fact ends and comes back', () => {
  const tracker = new EventTracker();
  const waiting = card('w', { waitingForOwner: true });
  const big = card('h', { contextNow: LIMIT });
  const outsider = card('o', { contextNow: LIMIT, inRelay: false });
  const first = tracker.update([waiting, big, outsider].flatMap(c => eventsOf('Game', c, LIMITS, now)));
  assert.deepEqual(first.map(e => e.key), ['wait:w', 'handover:h']);
  assert.match(first[0].text, /^Game: w waits for your answer/);
  assert.equal(tracker.update(eventsOf('Game', waiting, LIMITS, now)).length, 0);
  assert.equal(tracker.update([]).length, 0);
  assert.deepEqual(tracker.update(eventsOf('Game', waiting, LIMITS, now)).map(e => e.key), ['wait:w']);
});

test('a chat woken while waiting raises an event per new message', () => {
  const tracker = new EventTracker();
  assert.equal(tracker.update(eventsOf('Game', card('w', { wokenWhileWaiting: 1 }), LIMITS, now)).length, 1);
  assert.equal(tracker.update(eventsOf('Game', card('w', { wokenWhileWaiting: 1 }), LIMITS, now)).length, 0);
  assert.equal(tracker.update(eventsOf('Game', card('w', { wokenWhileWaiting: 2 }), LIMITS, now)).length, 1);
});

test('a chat quiet for over a day raises nothing', () => {
  assert.equal(eventsOf('Game', card('w', { waitingForOwner: true, lastAt: now - 24 * 60 * min - 1 }), LIMITS, now).length, 0);
  assert.equal(eventsOf('Game', card('w', { waitingForOwner: true, lastAt: now - 24 * 60 * min + 1 }), LIMITS, now).length, 1);
});

test('the status bar counts waits and hand-overs, and hides with none', () => {
  const events = [card('a', { waitingForOwner: true }), card('b', { waitingForOwner: true }), card('c', { contextNow: LIMIT })]
    .flatMap(c => eventsOf('Game', c, LIMITS, now));
  assert.equal(countText(events), '2 waiting for you · 1 to hand over');
  assert.equal(countText(eventsOf('Game', card('d', { contextNow: LIMIT }), LIMITS, now)), '1 to hand over');
  assert.equal(countText(eventsOf('Game', card('e', { wokenWhileWaiting: 1 }), LIMITS, now)), undefined);
});

test("a relay chat on another model than its phase's director raises an event naming both, counted on the status bar", () => {
  // A GPT model as a Codex chat records it (handoff/B2/codex-probe.md).
  for (const lead of ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-6.3-astra']) {
    const other = lead === 'claude-opus-5-5' ? 'claude-sonnet-5-5' : 'claude-opus-5-5';
    const events = (c: ChatCard) => eventsOf('Game', c, LIMITS, now, undefined, lead);
    assert.deepEqual(events(card('m', { model: lead })), [], `a developer on ${lead}`);
    const [event] = events(card('x', { model: other }));
    assert.equal(event?.key, `model:x:${other}:${lead}`, `a developer on ${other} under ${lead}`);
    assert.equal(event.text, `Game: x ran its last reply on ${other}, but its director runs ${lead}. Set ${lead} in the chat's window.`);
    assert.equal(countText([event]), '1 on another model');
    assert.equal(events(card('a', { role: 'auditor', model: other }))[0]?.kind, 'model', `an auditor on ${other} under ${lead}`);
    // The director is the measure, never flagged; a chat outside the relay or with no reply yet is not compared.
    assert.deepEqual(events(card('d', { role: 'director', model: other })), []);
    assert.deepEqual(events(card('o', { model: other, inRelay: false })), []);
    assert.deepEqual(events(card('n')), []);
  }
  // Older transcripts write the model with a dot.
  assert.deepEqual(eventsOf('Game', card('dot', { model: 'claude-opus-5.5' }), LIMITS, now, undefined, 'claude-opus-5-5'), []);
  // No director, or one whose model is not known yet: nothing to compare with.
  assert.deepEqual(eventsOf('Game', card('f', { model: 'claude-fable-5' }), LIMITS, now), []);
  const tracker = new EventTracker();
  assert.equal(tracker.update(eventsOf('Game', card('f', { model: 'claude-fable-5' }), LIMITS, now, undefined, 'claude-opus-5-5')).length, 1);
  assert.equal(tracker.update(eventsOf('Game', card('f', { model: 'claude-fable-5' }), LIMITS, now, undefined, 'claude-opus-5-5')).length, 0);
});

test('the newest director of a phase sets the model; a new director with no reply yet sets none, so no false alert after a hand-over', () => {
  const group = (directors: ChatCard[]): PhaseGroup => ({ name: 'Z2', steps: [], lastAt: now, costUsd: 0, columns: { director: directors, developer: [], auditor: [] } });
  const old = card('d1', { role: 'director', phase: 'Z2', model: 'claude-opus-5-5' });
  assert.deepEqual([...directorModels([group([])])], [['Z2', undefined]]);
  assert.equal(directorModels([group([old])]).get('Z2'), 'claude-opus-5-5');
  assert.equal(directorModels([group([old, card('d2', { role: 'director', phase: 'Z2', model: 'claude-sonnet-5-5' })])]).get('Z2'), 'claude-sonnet-5-5');
  // The successor on Sonnet has not replied yet: its predecessor's Opus must not flag a developer on Sonnet.
  const fresh = directorModels([group([old, card('d2', { role: 'director', phase: 'Z2' })])]).get('Z2');
  assert.equal(fresh, undefined);
  assert.deepEqual(eventsOf('Game', card('x', { model: 'claude-sonnet-5-5' }), LIMITS, now, undefined, fresh), []);
});

test('an archived chat raises no event and counts in no pop-up or status-bar total', () => {
  const archived = card('a', { archived: true, waitingForOwner: true, contextNow: LIMIT, model: 'gpt-5' });
  assert.deepEqual(eventsOf('Game', archived, LIMITS, now), []);
  assert.equal(countText(eventsOf('Game', archived, LIMITS, now)), undefined);
});
