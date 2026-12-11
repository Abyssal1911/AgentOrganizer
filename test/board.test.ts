import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { chat as baseChat } from './helpers';

const hour = 3600 * 1000;
const chat = (id: string, firstPrompt: string, from: number, to: number, costUsd = 1) =>
  baseChat(id, firstPrompt, { firstAt: from * hour, lastAt: to * hour, costUsd });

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

test('a later step prompt moves the card to the new step; the phase lists every step', () => {
  const dev = { ...chat('dev', '[Sandbox director → developer s1] reply-to: x\nBuild it.', 1, 9), stepStarts: [{ step: 's1', at: hour }, { step: 's2', at: 5 * hour }] };
  const old = chat('old', '[A2 director → developer] reply-to: x\nYou are the developer of step A2b.', 1, 2);
  const board = buildBoard([dev, old], new Map(), {});
  const sandbox = board.phases.find(p => p.name === 'Sandbox')!;
  assert.equal(sandbox.columns.developer[0].step, 's2');
  assert.deepEqual(sandbox.steps, ['s1', 's2']);
  assert.equal(board.phases.find(p => p.name === 'A2')!.columns.developer[0].step, 'A2');
});

test('an auditor\'s number is not a step of the phase', () => {
  const board = buildBoard([
    chat('dev', '[Z2 director → developer Z2a] reply-to: x', 1, 2),
    chat('aud', '[Z2 director → auditor 2] reply-to: x', 2, 3),
  ], new Map(), {});
  assert.deepEqual(board.phases[0].columns.auditor.map(c => c.id), ['aud']);
  assert.deepEqual(board.phases[0].steps, ['Z2a']);
});
