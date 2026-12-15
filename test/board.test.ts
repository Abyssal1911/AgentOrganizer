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

test('a card\'s title: the owner\'s, else role, phase and step, else VS Code\'s, never blank', () => {
  const vs = (title: string, titleSource: string) => ({ title, titleSource, archived: false });
  const board = buildBoard([
    chat('renamed', '[A2 director → developer A2f] reply-to: x', 1, 2),
    chat('auto', '[A2 director → developer A2e] reply-to: x', 1, 2),
    chat('predecessor', '[A2 director → developer] reply-to: x\nYou are the developer of step A2c.', 0, 1),
    chat('successor', '[A2 developer A2c → developer A2c] reply-to: x', 1, 2),
    chat('old', '[A2 director → developer] reply-to: x\nYou are the developer of step A2a.', 1, 2),
    chat('aud', '[A2 director → auditor 2] reply-to: x', 1, 2),
    chat('dir', '[A2 director] Planning.', 1, 2),
    chat('u1dev', 'Step U1d: long routes', 3, 9),
    chat('u1dir', 'You are the director/advisor', 3, 8),
    chat('bare', '', 1, 2),
    chat('other', 'Install godot', 1, 2),
  ], new Map([
    ['renamed', vs('My dev chat', 'user')],
    ['auto', vs('Long routes on big maps', 'auto')],
    ['old', vs('A2 developer: A2a', 'agent')],
    ['predecessor', vs('A2 developer: A2c', 'agent')],
    ['successor', vs('A2 developer: A2c (2)', 'agent')],
    ['u1dir', vs('ZombieRTS2 development update', 'auto')],
    ['other', vs('Install Godot and set up Git repo', 'auto')],
  ]), {});
  const cards = [...board.unsorted, ...board.phases.flatMap(p => Object.values(p.columns).flat())];
  const title = (id: string) => cards.find(c => c.id === id)!;
  assert.deepEqual(['renamed', 'auto', 'successor', 'old', 'aud', 'dir', 'u1dev', 'u1dir', 'bare', 'other'].map(id => title(id).title), [
    'My dev chat', 'A2 developer: A2e', 'A2 developer: A2c (2)', 'A2 developer: A2a', 'A2 auditor 2', 'A2 director',
    'U1 developer: U1d', 'U1 director', 'bare', 'Install Godot and set up Git repo',
  ]);
  // VS Code's own title, for matching a card to the chat list, only where it differs.
  assert.deepEqual(['auto', 'u1dir', 'renamed', 'old'].map(id => title(id).vscodeTitle),
    ['Long routes on big maps', 'ZombieRTS2 development update', undefined, undefined]);
  assert.ok(cards.every(c => c.title && !c.title.includes('undefined')));
  for (const phase of board.phases) {
    const shown = Object.values(phase.columns).flat().map(c => c.title);
    assert.equal(new Set(shown).size, shown.length, shown.join());
  }
});

test('cards of one phase with the same title are numbered by their first message, steadily', () => {
  const directors = [3, 1, 2].map(n => chat(`d${n}`, 'You are the director/advisor for ZombieRTS2.', n, n + 0.5));
  const titles = (extra: ReturnType<typeof chat>[], archived: string[]) => {
    const vs = new Map(archived.map(id => [id, { title: 'x', titleSource: 'auto', archived: true }]));
    const board = buildBoard([chat('dev', 'Step U1d: long routes', 0, 9), ...directors, ...extra], vs, {});
    return Object.fromEntries(board.phases[0].columns.director.map(c => [c.id, c.title]));
  };
  const before = titles([], []);
  assert.deepEqual(before, { d1: 'U1 director', d2: 'U1 director (2)', d3: 'U1 director (3)' });
  // A later chat comes last; an archived one keeps its number and everyone else's.
  assert.deepEqual(titles([chat('d4', 'You are the director/advisor.', 5, 6)], ['d1']), { ...before, d4: 'U1 director (4)' });
});

test('a step equal to its phase is no step, in a relay or not', () => {
  const board = buildBoard([chat('u1', 'We are starting step U1 of ZombieRTS2: vehicle driving.', 1, 2)],
    new Map([['u1', { title: 'Vehicle driving implementation', titleSource: 'auto', archived: false }]]), {});
  assert.equal(board.phases[0].columns.developer[0].title, 'Vehicle driving implementation');
});

test('"edited the project": a director\'s or auditor\'s writes under its own handoff/<phase>/ do not count, any other write does', () => {
  const edits = (...files: string[]) => ({ added: files.length, removed: 0, files: files.length, byFile: files.map(file => ({ file, added: 1, removed: 0 })) });
  const card = (firstPrompt: string, ...files: string[]) =>
    buildBoard([baseChat('c', firstPrompt, { changes: edits(...files) })], new Map(), {}).phases[0].columns;
  assert.equal(card('[B1 director]\nYou are the director', 'handoff/B1/charter.md', 'handoff/B1/notes.md').director[0].editedProject, false);
  assert.equal(card('[B1 director]\nYou are the director', 'handoff/B1/charter.md', 'src/x.ts').director[0].editedProject, true);
  assert.equal(card('[B1 director → auditor 1] reply-to: x\nAudit 1', 'handoff/B2/audit-1.md').auditor[0].editedProject, true);
  assert.equal(card('[B1 director → developer B1e] reply-to: x\nStep B1e', 'src/x.ts').developer[0].editedProject, false, 'a developer edits the project by design');
});
