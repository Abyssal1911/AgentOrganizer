import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { listedProjects } from '../src/store';
import { ChatLog } from '../src/transcripts';

const prompt = (text: string) => ({ type: 'user', timestamp: '2026-12-11T10:00:00Z', message: { role: 'user', content: text } });
const result = (id: string) => ({ type: 'user', timestamp: '2026-12-11T10:01:00Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const say = (content: object[], stop_reason: string) => ({
  type: 'assistant', timestamp: '2026-12-11T10:00:30Z',
  message: { id: `m${Math.random()}`, model: 'claude-opus-5-5', stop_reason, content, usage: { input_tokens: 10, output_tokens: 5 } },
});

function chat(...rows: object[]): ChatLog {
  const log = new ChatLog('t.jsonl', 'chat');
  log.ingest(rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return log;
}

test('a chat is mid-turn until its turn ends or is interrupted', () => {
  const log = chat(prompt('Build it.'));
  assert.equal(log.stats.turnOpen, true);
  log.ingest(JSON.stringify(say([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dotnet test' } }], 'tool_use')) + '\n');
  assert.equal(log.stats.turnOpen, true);
  log.ingest(JSON.stringify(result('t1')) + '\n' + JSON.stringify(say([{ type: 'text', text: 'Done.' }], 'end_turn')) + '\n');
  assert.equal(log.stats.turnOpen, false);
  log.ingest(JSON.stringify(prompt('Again.')) + '\n' + JSON.stringify(prompt('[Request interrupted by user]')) + '\n');
  assert.equal(log.stats.turnOpen, false);
});

test('a question in the question tool waits for the owner until answered', () => {
  const log = chat(prompt('Plan it.'), say([{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }], 'tool_use'));
  assert.equal(log.stats.askingOwner, true);
  log.ingest(JSON.stringify(result('q1')) + '\n');
  assert.equal(log.stats.askingOwner, false);
});

test('a director started without a tag is placed by its check-in line', () => {
  const log = chat(
    prompt('You are the director of the next phase of this project, and I am the owner.'),
    say([{ type: 'text', text: 'Which phase? I suggest Z2.' }], 'end_turn'),
    prompt('Z2.'),
    say([{ type: 'text', text: '[Z2 director]\nPhase Z2 it is.' }], 'end_turn'),
  );
  assert.equal(log.stats.checkIn, '[Z2 director]');
  const board = buildBoard([log.stats], new Map(), {});
  assert.deepEqual(board.phases.map(p => [p.name, p.columns.director.map(c => [c.id, c.inRelay])]), [['Z2', [['chat', true]]]]);
});

test('a check-in tag with no phase places nothing; the first tag with one does, as in the hooks (B1 Audit 1)', () => {
  const rows = [prompt('You are the director of the next phase.'), say([{ type: 'text', text: '[director]\nHello.' }], 'end_turn')];
  const bare = chat(...rows);
  assert.equal(bare.stats.checkIn, '');
  assert.deepEqual(buildBoard([bare.stats], new Map(), {}).phases, []);
  const later = chat(...rows, prompt('C3.'), say([{ type: 'text', text: '[C3 director]\nPhase C3 it is.' }], 'end_turn'));
  assert.equal(later.stats.checkIn, '[C3 director]');
  assert.deepEqual(buildBoard([later.stats], new Map(), {}).phases.map(p => [p.name, p.columns.director.length]), [['C3', 1]]);
  // A first message tagged with no phase gives way to a check-in that names one.
  const opened = chat(prompt('[director] Plan the next phase.'), say([{ type: 'text', text: '[C3 director]\nOK.' }], 'end_turn'));
  assert.deepEqual(buildBoard([opened.stats], new Map(), {}).phases.map(p => p.name), ['C3']);
});

test('only the listed project folders are shown, in their order', () => {
  const root = path.resolve('/home/.claude/projects');
  const projects = listedProjects(root, ['C:\\Games\\ZombieRTS2\\', ' "C:\\Tools\\Agent Organizer" ', '', 'c:\\games\\zombierts2']);
  assert.deepEqual(projects.map(p => [p.label, p.path, path.basename(p.dir)]), [
    ['ZombieRTS2', 'C:\\Games\\ZombieRTS2', 'C--Games-ZombieRTS2'],
    ['Agent Organizer', 'C:\\Tools\\Agent Organizer', 'C--Tools-Agent-Organizer'],
  ]);
});
