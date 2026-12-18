import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildBoard } from '../src/board';
import { asksOwner } from '../src/relay/messages';
import { mirror } from '../src/relay/mirror';
import { DEFAULT_LIMITS } from '../src/relay/limits';
import { Charter, readCharter, relayEntries, relayViews } from '../src/relay/view';
import { ChatLog } from '../src/transcripts';
import { chat } from './helpers';

const DIR_CHAT = '11111111-1111-4111-8111-111111111111';
const DEV_CHAT = '22222222-2222-4222-8222-222222222222';
const link = (id: string) => `agent-host-session://ahp-session/${id}`;
const cwd = path.resolve('/work/game');
let clock = Date.parse('2026-12-11T10:00:00Z');
let call = 0;

/** Transcript lines in the shape Claude Code writes them. */
const prompt = (text: string) => ({ type: 'user', cwd, timestamp: stamp(), message: { role: 'user', content: text } });
const say = (text: string) => assistant([{ type: 'text', text }]);
const tool = (id: string, name: string, input: object) => assistant([{ type: 'tool_use', id, name, input }]);
const result = (id: string, text: string, extra: object = {}) => ({
  type: 'user', cwd, timestamp: stamp(), ...extra,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] },
});
const send = (id: string, to: string, message: string) => tool(id, 'mcp__host__send_message', { session: link(to), delivery: 'queue', message });

function assistant(content: object[]) {
  return {
    type: 'assistant', cwd, timestamp: stamp(),
    message: { id: `msg${++call}`, model: 'claude-opus-5-5', content, usage: { input_tokens: 10, cache_read_input_tokens: 50000, output_tokens: 100 } },
  };
}

function stamp(): string {
  clock += 60000;
  return new Date(clock).toISOString();
}

function log(id: string, rows: object[]): ChatLog {
  const chat = new ChatLog(`${id}.jsonl`, id);
  chat.ingest(rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return chat;
}

const stepPrompt = `[Z2 director → developer] reply-to: ${link(DIR_CHAT)}\nStep Z2a: spawn points. Read .claude/agent-organizer/developer.md first.`;

const director = () => log('dir', [
  prompt('[Z2 director]\nYou are the director of phase Z2 of this project.'),
  tool('t1', 'mcp__host__create_session', { title: 'Z2 developer: Z2a', relationship: 'independent', workspace: cwd, worktree: false, prompt: stepPrompt }),
  result('t1', `New session created (${link(DEV_CHAT)}).`),
  prompt(`[Z2 developer → director] reply-to: ${link(DEV_CHAT)}\nPlan: add SpawnPoints.cs.`),
  send('t2', DEV_CHAT, `[Z2 director → developer] reply-to: ${link(DIR_CHAT)}\nApproved: build it.`),
  result('t2', '{"action":"queued","messageId":"m-2","revision":1,"status":"pending"}'),
  send('t3', DEV_CHAT, `[Z2 director → developer] reply-to: ${link(DIR_CHAT)}\nAlso add a test.`),
  result('t3', '{"action":"queued","messageId":"m-3","revision":1,"status":"pending"}'),
  tool('t4', 'mcp__host__send_message', { session: link(DEV_CHAT), operation: 'replace', messageId: 'm-2', expectedRevision: 1, message: `[Z2 director → developer] reply-to: ${link(DIR_CHAT)}\nApproved, with one test first.` }),
  result('t4', '{"action":"replaced","messageId":"m-2","revision":2,"status":"pending"}'),
  tool('t5', 'mcp__host__send_message', { session: link(DEV_CHAT), operation: 'cancel', messageId: 'm-3', expectedRevision: 1 }),
  result('t5', '{"action":"cancelled","messageId":"m-3","revision":1,"previousStatus":"pending"}'),
  send('t6', DEV_CHAT, 'no header, and the call failed'),
  { ...result('t6', 'Session not found'), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't6', is_error: true, content: 'Session not found' }] } },
  say('[Z2 director → owner]\n1. How fast should zombies walk?\n   a) 1.0 m/s  b) 1.5 m/s  c) other: ___'),
  prompt(`[Z2 developer → director] reply-to: ${link(DEV_CHAT)}\nReport: built.`),
  say('Waiting for the owner on question 1; your message is noted.'),
]);

const developer = () => log('dev', [
  prompt(stepPrompt),
  result('e1', 'ok', { toolUseResult: { filePath: path.join(cwd, 'src', 'SpawnPoints.cs'), type: 'create', content: 'a\nb\nc\n' } }),
  send('d1', DIR_CHAT, `[Z2 developer → director] reply-to: ${link(DEV_CHAT)}\nPlan: add SpawnPoints.cs.`),
  result('d1', '{"action":"started","messageId":"m-9","revision":1,"status":"processing"}'),
  send('d2', DIR_CHAT, `[Z2 developer → director] reply-to: ${link(DEV_CHAT)}\nReport: built.`),
  result('d2', '{"action":"queued","messageId":"m-10","revision":1,"status":"pending"}'),
]);

test('relay messages are read from a chat\'s transcript', () => {
  const d = director().stats;
  assert.deepEqual(d.relay.map(m => [m.kind, m.toChatId, m.text.split('\n')[1], m.cancelled]), [
    ['create', DEV_CHAT, 'Step Z2a: spawn points. Read .claude/agent-organizer/developer.md first.', false],
    ['send', DEV_CHAT, 'Approved, with one test first.', false],
    ['send', DEV_CHAT, 'Also add a test.', true],
  ]);
  assert.deepEqual(d.relay[1].header, { phase: 'Z2', from: 'director', to: 'developer', replyTo: link(DIR_CHAT) });
  assert.equal(d.waitingForOwner, true);
  assert.equal(d.wokenWhileWaiting, 1);

  const dev = developer().stats;
  assert.deepEqual(dev.relay.map(m => m.changes), [{ added: 3, removed: 0, files: 1 }, { added: 0, removed: 0, files: 0 }]);
  assert.equal(dev.waitingForOwner, false);
});

test('the owner\'s answer ends the wait', () => {
  const d = director();
  d.ingest(JSON.stringify(prompt('b) 1.5 m/s')) + '\n');
  assert.equal(d.stats.waitingForOwner, false);
});

test('the owner header counts only on a reply\'s first line', () => {
  assert.equal(asksOwner('[Z2 director → owner]\n1. How fast should zombies walk?'), true);
  assert.equal(asksOwner('The protocol says: first the header `[<phase> director → owner]`, then questions.'), false);
  assert.equal(asksOwner('Done.\n[Z2 director → owner]'), false);
  assert.equal(asksOwner('[Z2 director]\nChecked in.'), false);
  assert.equal(asksOwner(`[Z2 director → developer] reply-to: ${link(DIR_CHAT)}\nApproved.`), false);
});

test('a relay phase: both ends on the board, charter, steps and alerts', () => {
  const chats = [director().stats, developer().stats];
  const titles = new Map([
    ['dir', { title: 'Z2 director', archived: false, chatId: DIR_CHAT }],
    ['dev', { title: 'Z2 developer: Z2a', archived: false, chatId: DEV_CHAT }],
  ]);
  const board = buildBoard(chats, titles, {});
  assert.deepEqual(board.phases.map(p => [p.name, p.columns.director.map(c => c.id), p.columns.developer.map(c => c.id)]), [['Z2', ['dir'], ['dev']]]);

  // In time order: the fixture's director transcript was written before the developer's.
  const entries = relayEntries(board, chats);
  assert.deepEqual(entries.map(e => `${e.from.title} > ${e.to.title}`), [
    'Z2 director > Z2 developer: Z2a',
    'Z2 director > Z2 developer: Z2a',
    'Z2 director > Z2 developer: Z2a',
    'Z2 developer: Z2a > Z2 director',
    'Z2 developer: Z2a > Z2 director',
  ]);

  const draft: Charter = { status: 'draft', line: 'draft', rounds: 1, file: 'handoff/Z2/charter.md' };
  const now = Date.parse('2026-12-11T12:00:00Z');
  const view = relayViews(board, entries, new Map(), () => draft, { limits: DEFAULT_LIMITS, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 }, now).get('Z2')!;
  assert.deepEqual(view.steps, [{ title: 'Z2 developer: Z2a', sent: 2 }]);
  assert.deepEqual(view.lines.map(l => l.summary), ['Step Z2a: spawn points. Read .claude/agent-organizer/developer.md first.', 'Approved, with one test first.', 'Also add a test.', 'Plan: add SpawnPoints.cs.', 'Report: built.']);
  assert.deepEqual(view.links, { dir: ['Z2 developer: Z2a'], dev: ['Z2 director'] });
  assert.deepEqual(view.alerts.map(a => a.level + ': ' + a.text), [
    'stop: Chats are messaging each other, but the charter is not marked approved.',
    'stop: Z2 director waits for your answer (cache cold: your answer re-reads the whole chat).',
    'warn: Z2 director got 1 chat message(s) while waiting for you; check it did not act on them.',
  ]);
  // One review round allowed: two plans and reports are the most a step may send without a stop.
  const approved: Charter = { ...draft, status: 'approved' };
  assert.equal(relayViews(board, entries, new Map(), () => approved, { limits: DEFAULT_LIMITS, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 }, now).get('Z2')!.alerts.some(a => a.text.includes('Z2a sent')), false);
  // The director's task is the phase's goal, from the charter; the developer keeps its own.
  const developerTask = board.phases[0].columns.developer[0].task;
  relayViews(board, entries, new Map(), () => ({ ...approved, goal: { line: 'Zombies for Z2', full: 'Zombies for Z2.' } }), { limits: DEFAULT_LIMITS, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 }, now);
  assert.equal(board.phases[0].columns.director[0].task?.line, 'Zombies for Z2');
  assert.equal(board.phases[0].columns.developer[0].task, developerTask);
});

test('a draft charter\'s goal placeholder is no goal; a goal is read whatever the line endings', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-draft-'));
  try {
    fs.mkdirSync(path.join(project, 'handoff', 'Z2'), { recursive: true });
    const draft = fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'charter.md'), 'utf8').replace(/\r\n/g, '\n');
    const goal = (text: string) => {
      fs.writeFileSync(path.join(project, 'handoff', 'Z2', 'charter.md'), text);
      return readCharter(project, 'Z2').goal?.line;
    };
    assert.equal(goal(draft), undefined);
    const written = draft.replace(/Base commit: <[^>]*>/, 'Zombies that wander. Base commit: abc.');
    assert.equal(goal(written), 'Zombies that wander');
    assert.equal(goal(written.replace(/\n/g, '\r\n')), 'Zombies that wander');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('messages are mirrored once, numbered after what the folder holds', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-mirror-'));
  try {
    const dir = path.join(project, 'handoff', 'Z2');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'charter.md'), 'Status: draft');
    fs.writeFileSync(path.join(dir, '004-director.md'), 'An earlier file in the folder.');
    const chats = [director().stats, developer().stats];
    const titles = new Map([['dir', { title: 'Z2 director', archived: false, chatId: DIR_CHAT }], ['dev', { title: 'Z2 developer: Z2a', archived: false, chatId: DEV_CHAT }]]);
    const entries = relayEntries(buildBoard(chats, titles, {}), chats);

    const files = mirror(project, entries);
    assert.deepEqual([...files.values()], [
      'handoff/Z2/005-director-developer.md', 'handoff/Z2/006-director-developer.md', 'handoff/Z2/007-director-developer.md',
      'handoff/Z2/008-developer-director.md', 'handoff/Z2/009-developer-director.md',
    ]);
    const first = fs.readFileSync(path.join(project, 'handoff/Z2/005-director-developer.md'), 'utf8');
    assert.match(first, /To: Z2 developer: Z2a \(agent-host-session:\/\/ahp-session\/2222.*\), as the first message of a new chat/);
    assert.match(first, /\n\n\[Z2 director → developer\] reply-to: .*\nStep Z2a/);
    assert.match(fs.readFileSync(path.join(project, 'handoff/Z2/007-director-developer.md'), 'utf8'), /cancelled this message/);

    // Read again: the same files, nothing new.
    assert.deepEqual(mirror(project, entries), files);
    assert.equal(fs.readdirSync(dir).filter(n => /^\d{3}-/.test(n)).length, 6);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('the review-rounds alert counts plans and reports only', () => {
  const board = buildBoard([chat('dir', '[Z2 director]\nYou are the director.'), chat('dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a')], new Map(), {});
  const [dir] = board.phases[0].columns.director;
  const [dev] = board.phases[0].columns.developer;
  const entry = (text: string, at: number) => ({ phase: 'Z2', from: { id: dev.id, title: dev.title, role: 'developer' }, to: { id: dir.id, title: dir.title, role: 'director' },
    message: { key: `k${at}`, at, kind: 'send' as const, text: `[Z2 developer Z2a → director] reply-to: x\n${text}`, cancelled: false, whileWaiting: false, changes: { added: 0, removed: 0, files: 0 } } });
  const charter: Charter = { status: 'approved', rounds: 3, file: 'c' };
  const sent = (texts: string[]) => relayViews(board, texts.map(entry), new Map(), () => charter, { limits: DEFAULT_LIMITS, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 }).get('Z2')!;
  const others = ['Committed: 1a2b3c4.', 'Question 1: which folder?', 'Handed over: my successor is agent-host-session://ahp-session/x.',
    'Line check: I stopped at the stop line.', 'Waiting for your answer.', 'Planned to finish today; see the report soon.'];
  assert.deepEqual(sent(others).steps, [{ title: dev.title, sent: 0 }]);
  assert.equal(sent(others).alerts.some(a => a.text.includes('plans and reports')), false);
  const reviews = ['Plan for Z2a', 'Plan, round 2', 'Plan (round 3)', 'Plan round 4', 'Report: built', 'Report, round 2', 'report round 3'];
  assert.deepEqual(sent([...others, ...reviews]).steps, [{ title: dev.title, sent: 7 }]);
  assert.match(sent(reviews).alerts.map(a => a.text).join(), /sent 7 plans and reports; the charter allows 3 review rounds/);
});

test('the board warns when a charter still mentions a context exemption or a hard cap (B1 handover 2)', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-draft-'));
  try {
    fs.mkdirSync(path.join(project, 'handoff', 'Z2'), { recursive: true });
    const template = fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'charter.md'), 'utf8').replace(/\r\n/g, '\n');
    const old = template.replace(/^- Context per chat:.*$/m, '- Context per chat: the director may grant a developer a context exemption, up to the hard cap of 500,000 tokens.');
    assert.notEqual(old, template);
    const board = buildBoard([chat('dir', '[Z2 director]\nYou are the director.')], new Map(), {});
    const alerts = (text: string) => {
      fs.writeFileSync(path.join(project, 'handoff', 'Z2', 'charter.md'), text);
      return relayViews(board, [], new Map(), phase => readCharter(project, phase), { limits: DEFAULT_LIMITS, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 })
        .get('Z2')!.alerts.filter(a => /exemption/.test(a.text));
    };
    assert.deepEqual(alerts(template), []);
    assert.deepEqual(alerts(old).map(a => [a.level, a.text]), [['warn',
      'The charter still mentions a context exemption or a hard cap. Neither exists any more: every chat hands over at its role\'s limit. Rewrite that line from the template.']]);
    assert.equal(alerts(old.replace('exemption, up to the hard cap', 'exemption')).length, 1);
    assert.equal(alerts(`${template}\n<!-- an old hard cap -->\n`).length, 0, 'a comment does not count');
    assert.equal(alerts(template.replace('## Steps\n', '## Steps\n7. B2f: the board warns when a charter still mentions a context exemption or hard cap.\n')).length, 0,
      'only the Limits section counts: B2\'s own charter names the fix in its steps');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('the size alert uses each role\'s hand-over limit', () => {
  const board = buildBoard([chat('dir', '[Z2 director]\nYou are the director.', { contextNow: 160000 }),
    chat('dev', '[Z2 director → developer Z2a] reply-to: x\nStep Z2a', { contextNow: 160000 })], new Map(), {});
  const charter: Charter = { status: 'approved', rounds: 3, file: 'c' };
  const alerts = (limits = DEFAULT_LIMITS) => relayViews(board, [], new Map(), () => charter, { limits, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 })
    .get('Z2')!.alerts.map(a => a.text);
  assert.deepEqual(alerts(), ['Z2 director is past the size limit (160k); it should hand over.']);
  assert.deepEqual(alerts({ ...DEFAULT_LIMITS, director: 200000, developer: 150000 }), ['Z2 developer: Z2a is past the size limit (160k); it should hand over.']);
});

test('an archived chat raises no phase alert; the same chat live does', () => {
  const board = buildBoard([chat('dir', '[Z2 director]\nYou are the director.', { contextNow: 326000 })], new Map(), {});
  const [dir] = board.phases[0].columns.director;
  Object.assign(dir, { waitingForOwner: true, wokenWhileWaiting: 7 });
  const charter: Charter = { status: 'approved', rounds: 3, file: 'c' };
  const alerts = () => relayViews(board, [], new Map(), () => charter, { limits: DEFAULT_LIMITS, noReplyMs: 600000, stepHours: 3, stepsPerRun: 3 })
    .get('Z2')!.alerts.map(a => a.text);
  assert.equal(alerts().length, 3);
  dir.archived = true;
  assert.deepEqual(alerts(), []);
});
