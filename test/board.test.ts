import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { zeroUsage } from '../src/pricing';
import { ChatStats, noChanges } from '../src/transcripts';

const hour = 3600 * 1000;
const chat = (id: string, firstPrompt: string, from: number, to: number, costUsd = 1): ChatStats => ({
  id, file: '', firstPrompt, firstAt: from * hour, lastAt: to * hour, calls: 1,
  contextNow: 0, contextPeak: 0, totals: zeroUsage(), costUsd, lastReply: '', changes: noChanges(),
  relay: [], waitingForOwner: false, wokenWhileWaiting: 0, turnOpen: false, askingOwner: false, checkIn: '',
});

test('directors and auditors join the developer phase they overlap most', () => {
  const board = buildBoard([
    chat('dev-u1d', 'Step U1d: long routes', 1, 7),
    chat('dev-z1', 'Step Z1: zombies', 7, 14),
    chat('dir-u1', 'You are the director/advisor', 0, 6),
    chat('dir-z1', 'You are the director/advisor', 7.5, 13.5),
    chat('aud', 'Do an audit of the work so far', 6, 7.2),
    chat('setup', 'Install godot', 0, 1),
  ], new Map([['dev-z1', { title: 'Z1 zombies implementation plan', archived: false }]]), {});

  assert.deepEqual(board.phases.map(p => p.name), ['Z1', 'U1']);
  const [z1, u1] = board.phases;
  assert.deepEqual(z1.columns.director.map(c => c.id), ['dir-z1']);
  assert.deepEqual(z1.columns.developer.map(c => c.title), ['Z1 zombies implementation plan']);
  assert.deepEqual(u1.columns.director.map(c => c.id), ['dir-u1']);
  assert.deepEqual(u1.columns.auditor.map(c => c.id), ['aud']);
  assert.equal(u1.columns.auditor[0].phaseGuessed, true);
  assert.deepEqual(board.unsorted.map(c => c.id), ['setup']);
  assert.equal(board.costUsd, 6);
});

test('the owner\'s overrides win', () => {
  const board = buildBoard([
    chat('dev', 'Step U1d: long routes', 1, 7),
    chat('dir', 'You are the director/advisor', 0, 6),
    chat('plan', 'I have a 2d video game I want to create', 0, 2),
  ], new Map(), { dir: { phase: 'Z1' }, plan: { role: 'director', phase: 'C1' } });

  assert.deepEqual(board.phases.map(p => [p.name, p.columns.director.map(c => c.id)]),
    [['U1', []], ['Z1', ['dir']], ['C1', ['plan']]]);
  assert.equal(board.phases[1].columns.director[0].overridden, true);
});
