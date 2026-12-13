import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatCard } from '../src/board';
import { countText, eventsOf, EventTracker } from '../src/events';
import { card as baseCard } from './helpers';

// The Board view's script, which also exports for Node.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { statusOf, hiddenFromStrip, STATUSES, STALL_MS } = require('../../media/status.js');

const now = Date.parse('2026-12-11T12:00:00Z');
const min = 60 * 1000;
const LIMIT = 250000;

const card = (id: string, extra: Partial<ChatCard> = {}) => baseCard(id, { lastAt: now - min, ...extra });

test('the strip puts each chat in one group, most urgent first', () => {
  assert.deepEqual(STATUSES.map((s: { key: string }) => s.key), ['waiting', 'noreply', 'handover', 'working', 'stalled', 'idle']);
  assert.equal(statusOf(card('a', { waitingForOwner: true, contextNow: LIMIT, turnOpen: true }), now, LIMIT), 'waiting');
  assert.equal(statusOf(card('b', { contextNow: LIMIT, turnOpen: true }), now, LIMIT), 'handover');
  assert.equal(statusOf(card('c', { contextNow: LIMIT - 1, turnOpen: true }), now, LIMIT), 'working');
  assert.equal(statusOf(card('d'), now, LIMIT), 'idle');
  // An exempt chat needs no hand-over until it says it can hand over.
  assert.equal(statusOf(card('e', { contextNow: LIMIT, exempt: { since: 0, statement: 'still needed' } }), now, LIMIT), 'idle');
  assert.equal(statusOf(card('f', { contextNow: LIMIT, exempt: { since: 0, statement: 'can hand over' } }), now, LIMIT), 'handover');
});

test('a turn is stalled only after 10 minutes with no new line', () => {
  assert.equal(STALL_MS, 10 * min);
  assert.equal(statusOf(card('a', { turnOpen: true, lastAt: now - STALL_MS }), now, LIMIT), 'working');
  assert.equal(statusOf(card('b', { turnOpen: true, lastAt: now - STALL_MS - 1 }), now, LIMIT), 'stalled');
});

test('a chat removed from the strip stays off it until it does something new', () => {
  const hidden = { a: now - min };
  assert.equal(hiddenFromStrip(card('a'), hidden), true);
  assert.equal(hiddenFromStrip(card('a', { lastAt: now }), hidden), false);
  assert.equal(hiddenFromStrip(card('b'), hidden), false);
  assert.equal(hiddenFromStrip(card('constructor'), hidden), false);
});

test('the notifier raises one event per new fact, and again when a fact ends and comes back', () => {
  const tracker = new EventTracker();
  const waiting = card('w', { waitingForOwner: true });
  const big = card('h', { contextNow: LIMIT });
  const outsider = card('o', { contextNow: LIMIT, inRelay: false });
  const first = tracker.update([waiting, big, outsider].flatMap(c => eventsOf('Game', c, LIMIT, now)));
  assert.deepEqual(first.map(e => e.key), ['wait:w', 'handover:h']);
  assert.match(first[0].text, /^Game: w waits for your answer/);
  assert.equal(tracker.update(eventsOf('Game', waiting, LIMIT, now)).length, 0);
  assert.equal(tracker.update([]).length, 0);
  assert.deepEqual(tracker.update(eventsOf('Game', waiting, LIMIT, now)).map(e => e.key), ['wait:w']);
});

test('a chat woken while waiting raises an event per new message', () => {
  const tracker = new EventTracker();
  assert.equal(tracker.update(eventsOf('Game', card('w', { wokenWhileWaiting: 1 }), LIMIT, now)).length, 1);
  assert.equal(tracker.update(eventsOf('Game', card('w', { wokenWhileWaiting: 1 }), LIMIT, now)).length, 0);
  assert.equal(tracker.update(eventsOf('Game', card('w', { wokenWhileWaiting: 2 }), LIMIT, now)).length, 1);
});

test('a chat quiet for over a day raises nothing', () => {
  assert.equal(eventsOf('Game', card('w', { waitingForOwner: true, lastAt: now - 24 * 60 * min - 1 }), LIMIT, now).length, 0);
  assert.equal(eventsOf('Game', card('w', { waitingForOwner: true, lastAt: now - 24 * 60 * min + 1 }), LIMIT, now).length, 1);
});

test('the status bar counts waits and hand-overs, and hides with none', () => {
  const events = [card('a', { waitingForOwner: true }), card('b', { waitingForOwner: true }), card('c', { contextNow: LIMIT })]
    .flatMap(c => eventsOf('Game', c, LIMIT, now));
  assert.equal(countText(events), '2 waiting for you · 1 to hand over');
  assert.equal(countText(eventsOf('Game', card('d', { contextNow: LIMIT }), LIMIT, now)), '1 to hand over');
  assert.equal(countText(eventsOf('Game', card('e', { wokenWhileWaiting: 1 }), LIMIT, now)), undefined);
});

test('a relay chat whose last reply ran on a model other than Opus 5.5 raises an event, counted on the status bar', () => {
  const tracker = new EventTracker();
  const fable = card('f', { model: 'claude-fable-5' });
  const first = tracker.update([fable, card('o', { model: 'claude-opus-5-5' }), card('d', { model: 'claude-opus-5.5' }), card('n'),
    card('x', { model: 'claude-fable-5', inRelay: false })].flatMap(c => eventsOf('Game', c, LIMIT, now)));
  assert.deepEqual(first.map(e => e.key), ['model:f:claude-fable-5']);
  assert.match(first[0].text, /^Game: f ran its last reply on claude-fable-5, not Opus 5\.5/);
  assert.equal(countText(first), '1 on another model');
  assert.equal(tracker.update(eventsOf('Game', fable, LIMIT, now)).length, 0);
});
