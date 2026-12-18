import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';

const templates = path.join(__dirname, '..', '..', 'templates');
const text = (name: string) => fs.readFileSync(path.join(templates, name), 'utf8').replace(/\r\n/g, '\n');
const words = (name: string) => text(name).split(/\s+/).filter(Boolean).length;
/** The .md files a reading line names, in its order. */
const named = (line: string) => [...line.matchAll(/`(?:[^`\s]*\/)?([\w-]+\.md)`/g)].map(m => m[1]);

/** What each role reads before it works, and the most words that may take (B1 charter, step B1a). */
const ROLES = [
  { role: 'director', budget: 1500, reads: ['director-prompt.md', 'director.md', 'phase-rules.md', 'relay-protocol.md'] },
  { role: 'developer', budget: 1100, reads: ['developer.md', 'phase-rules.md', 'relay-protocol.md'] },
  { role: 'auditor', budget: 700, reads: ['auditor.md', 'phase-rules.md'] },
];

test('the texts name each role\'s reading, the role\'s own text first', () => {
  const first = /^First read\b.*$/m.exec(text('director-prompt.md'))?.[0] ?? '';
  assert.deepEqual(['director-prompt.md', ...named(first)], ROLES[0].reads);
  for (const { role, reads } of ROLES.slice(1)) {
    const line = new RegExp(`^- ${role}: .*$`, 'm').exec(text('director.md'))?.[0] ?? '';
    assert.deepEqual(named(line), reads, `${role}'s reading line in director.md`);
  }
});

test('each role reads no more than its word budget before it works', () => {
  for (const { role, budget, reads } of ROLES) {
    const total = reads.reduce((sum, name) => sum + words(name), 0);
    assert.ok(total <= budget, `${role} reads ${total} words, budget ${budget}`);
  }
});

test('the texts carry no hand-over limit number', () => {
  for (const name of fs.readdirSync(templates)) {
    assert.doesNotMatch(text(name), /\b\d{3}(k|,000) tokens\b/, name);
  }
});

test('the formats the board reads are still taught', () => {
  const taught: [string, RegExp][] = [
    ['relay-protocol.md', /`\[<phase> <from> → <to>\] reply-to: <your chat link>`/],
    ['relay-protocol.md', /"Plan" or "Report"/],
    ['relay-protocol.md', /`\(no reply needed\)`/],
    ['relay-protocol.md', /`\[<phase> director → owner\]`/],
    ['relay-protocol.md', /-quick/],
    ['director-prompt.md', /`\[<phase> director\]`/],
    ['director.md', /merge-proposal\.json/],
    ['director.md', /`## Goal`/],
    ['director.md', /"What to audit"/],
    ['auditor.md', /`\[<phase> auditor <n> → director\] reply-to: <your chat link>`/],
    ['phase-rules.md', /push, pull, merge, rebase/],
    // B1c: tests run in the background with their usual minutes named, never waited out with sleep.
    ['phase-rules.md', /in the background/],
    ['phase-rules.md', /never (wait|sleep)/],
    ['phase-rules.md', /~10 min/],
    // B1d: the director archives finished chats; hooks cannot call the host's tools.
    ['director.md', /`archive_chat`/],
  ];
  for (const [name, format] of taught) {
    assert.match(text(name), format, name);
  }
});

test('every role that creates chats reads to prefer independent ones', () => {
  const line = 'Create independent chats (`relationship: "independent"`); sub-chats work but are not preferred.';
  for (const { role, reads } of ROLES.filter(r => r.role !== 'auditor')) {
    assert.ok(reads.some(name => text(name).replace(/\s+/g, ' ').includes(line)), role);
  }
});
