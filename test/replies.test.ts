import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatCard } from '../src/board';
import { eventsOf } from '../src/events';
import { DEFAULT_LIMITS } from '../src/relay/limits';
import { RelayLog } from '../src/relay/messages';
import { awaitingReplies, noReplyAlerts } from '../src/relay/replies';
import { RelayEntry } from '../src/relay/view';
import { card as baseCard } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { statusOf } = require('../../media/status.js');

const min = 60 * 1000;
const t0 = Date.parse('2026-12-11T12:00:00Z');
const NO_REPLY = 10 * min;

const card = (id: string, role: ChatCard['role'], extra: Partial<ChatCard> = {}) => baseCard(id, { title: `Z2 ${id}`, role, phase: 'Z2', lastAt: t0, ...extra });

function entry(from: ChatCard, to: ChatCard, at: number, extra: { cancelled?: boolean; whileWaiting?: boolean; text?: string } = {}): RelayEntry {
  return {
    phase: 'Z2',
    from: { id: from.id, title: from.title, role: from.role },
    to: { id: to.id, title: to.title, role: to.role },
    message: {
      key: `${from.id}:${at}`, at, kind: 'send', text: extra.text ?? '', cancelled: !!extra.cancelled, whileWaiting: !!extra.whileWaiting,
      changes: { added: 0, removed: 0, files: 0 },
    },
  };
}

test('a chat that ended its turn without answering a message awaits a reply from the end of that turn', () => {
  const dir = card('director', 'director', { lastAt: t0 + 2 * min });
  const dev = card('developer', 'developer', { lastAt: t0 });
  awaitingReplies([dir, dev], [entry(dev, dir, t0)]);
  assert.deepEqual(dir.awaitingReply, { since: t0 + 2 * min, from: 'Z2 developer' });
  assert.equal(dev.awaitingReply, undefined);
});

test('no reply is awaited once answered, while working, while asking the owner, or for a cancelled message', () => {
  const cases: [string, Partial<ChatCard>, (dir: ChatCard, dev: ChatCard) => RelayEntry[]][] = [
    ['answered', {}, (dir, dev) => [entry(dev, dir, t0), entry(dir, dev, t0 + min)]],
    ['answered by creating the next chat', {}, (dir, dev) => [entry(dev, dir, t0), entry(dir, card('auditor', 'auditor'), t0 + min)]],
    ['working', { turnOpen: true }, (dir, dev) => [entry(dev, dir, t0)]],
    ['asking the owner', { waitingForOwner: true }, (dir, dev) => [entry(dev, dir, t0)]],
    ['cancelled', {}, (dir, dev) => [entry(dev, dir, t0, { cancelled: true })]],
  ];
  for (const [name, state, entries] of cases) {
    const dir = card('director', 'director', state);
    const dev = card('developer', 'developer');
    awaitingReplies([dir, dev], entries(dir, dev));
    assert.equal(dir.awaitingReply, undefined, name);
  }
});

test('a message needs no reply when marked so, or once its sender has moved on to another chat of the same role', () => {
  const dir = card('director', 'director', { lastAt: t0 + 2 * min });
  const dev = card('developer', 'developer', { lastAt: t0 + min });
  const auditor = card('auditor', 'auditor', { turnOpen: true });
  // The audit's case: the director messages the developer, then creates an auditor; the developer's silence is real.
  awaitingReplies([dir, dev, auditor], [entry(dev, dir, t0 - min), entry(dir, dev, t0), entry(dir, auditor, t0 + min)]);
  assert.deepEqual(dev.awaitingReply, { since: t0 + min, from: 'Z2 director' });
  // 19:46 in phase A1: the same, but the approval closed the step; with the marker the developer rightly stays silent.
  const closing = entry(dir, dev, t0, { text: '[Z2 director → developer] reply-to: x\nApproved; that ends Z2a.\n(no reply needed)' });
  awaitingReplies([dir, dev, auditor], [entry(dev, dir, t0 - min), closing, entry(dir, auditor, t0 + min)]);
  assert.equal(dev.awaitingReply, undefined);
  // The marker counts only on a line of its own.
  awaitingReplies([dir, dev], [entry(dir, dev, t0, { text: 'Reply, (no reply needed) is not meant here.' })]);
  assert.notEqual(dev.awaitingReply, undefined);
  // The director moved on to the next step's developer.
  const dev2 = card('developer2', 'developer', { turnOpen: true });
  awaitingReplies([dir, dev, dev2], [entry(dir, dev, t0), entry(dir, dev2, t0 + min)]);
  assert.equal(dev.awaitingReply, undefined);
  // The same approval with nothing after it: the director waits for the developer.
  awaitingReplies([dir, dev], [entry(dev, dir, t0 - min), entry(dir, dev, t0)]);
  assert.deepEqual(dev.awaitingReply, { since: t0 + min, from: 'Z2 director' });
});

test('a message sent while its sender waits for the owner needs no reply', () => {
  // 20:27 in this phase: the director, waiting for the owner, told the developer "your plan is noted".
  const dir = card('director', 'director', { waitingForOwner: true });
  const dev = card('developer', 'developer', { lastAt: t0 + min });
  awaitingReplies([dir, dev], [entry(dev, dir, t0 - min), entry(dir, dev, t0, { whileWaiting: true })]);
  assert.equal(dev.awaitingReply, undefined);
  assert.equal(dir.awaitingReply, undefined);

  const log = new RelayLog('dir');
  log.assistant([{ type: 'text', text: '[Z2 director → owner]\n1. Which?' }], t0);
  log.assistant([{ type: 'tool_use', id: 's1', name: 'mcp__host__send_message', input: { session: 'x', message: '[Z2 director → developer] reply-to: y\nNoted.' } }], t0 + min);
  log.user('Owner: b.', 'Owner: b.');
  log.assistant([{ type: 'tool_use', id: 's2', name: 'mcp__host__send_message', input: { session: 'x', message: '[Z2 director → developer] reply-to: y\nApproved.' } }], t0 + 2 * min);
  assert.deepEqual(log.messages.map(m => m.whileWaiting), [true, false]);
});

test('the strip, the notifier and the phase show a missing reply only after the no-reply time', () => {
  const dir = card('director', 'director', { awaitingReply: { since: t0, from: 'Z2 developer' } });
  assert.equal(statusOf(dir, t0 + NO_REPLY, DEFAULT_LIMITS, NO_REPLY), 'idle');
  assert.equal(statusOf(dir, t0 + NO_REPLY + 1, DEFAULT_LIMITS, NO_REPLY), 'noreply');
  assert.equal(statusOf({ ...dir, waitingForOwner: true }, t0 + NO_REPLY + 1, DEFAULT_LIMITS, NO_REPLY), 'waiting');

  assert.equal(eventsOf('Game', dir, DEFAULT_LIMITS, t0 + NO_REPLY, NO_REPLY).length, 0);
  const [event] = eventsOf('Game', dir, DEFAULT_LIMITS, t0 + NO_REPLY + 1, NO_REPLY);
  assert.equal(event.kind, 'noreply');
  assert.equal(event.text, 'Game: Z2 director has not answered Z2 developer for 10 minutes.');

  assert.deepEqual(noReplyAlerts([dir], t0 + NO_REPLY, NO_REPLY), []);
  assert.deepEqual(noReplyAlerts([dir], t0 + 25 * min, NO_REPLY), [{ level: 'warn', text: 'Z2 director has not answered Z2 developer for 25 minutes.' }]);
});
