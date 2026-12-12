import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { clip, TASK_MAX, taskOf } from '../src/task';

const prompt = (name: string) => fs.readFileSync(path.join(__dirname, '..', '..', 'test', 'fixtures', 'prompts', `${name}.md`), 'utf8');

test('a step prompt\'s task is the first sentence of its goal, without markdown', () => {
  assert.equal(taskOf(prompt('001-director-developer'))?.line,
    'Rework the shared role texts in templates/ (phase-rules.md, relay-protocol.md, director.md…');
  assert.equal(taskOf(prompt('022-director-developer'))?.line,
    'Make the board and setup show the owner what the relay is doing, and give the owner control of the…');
  assert.equal(taskOf(prompt('067-director-developer'))?.line,
    'Each agent\'s card on the board gets a clearer title and, beneath it, a description of its task in…');
  // No goal heading: the paragraph under the first heading.
  assert.equal(taskOf(prompt('039-director-auditor'))?.line,
    'Steps A2b and A2c on branch a2: git log a857b36..6447a41 (A2b 6ab54b5, A2c 6447a41, v0.7.0)');
  assert.equal(taskOf(prompt('charter'))?.line,
    'Build the A1 improvement plan (handoff/A1/improvement-plan.md, sections A2a to A2c, then the…');
  // The hover holds more of the paragraph than the line.
  assert.ok(taskOf(prompt('001-director-developer'))!.full.includes('and fix the false'));
});

test('an audit prompt\'s task: what to audit, else the subject its first heading names', () => {
  const read = 'Read the rules first.\n\n';
  assert.equal(taskOf(`${read}# Audit 2 of phase A1: the ZombieRTS2 way of working\n\nThe owner builds the game by vibe coding.\n\n## Read first\n1. The charter.`)?.line,
    'The ZombieRTS2 way of working');
  assert.equal(taskOf(`${read}## Context\nThe owner builds games.\n\n## What to audit\nStep Z2a, commit abc.`)?.line, 'Step Z2a, commit abc');
  // A goal comes first; a heading with no subject is no task.
  assert.equal(taskOf('# Step A1a: measurements\n\n## Goal\nMeasure the organizer.')?.line, 'Measure the organizer');
  assert.equal(taskOf('## Read first\nThe charter.')?.line, 'The charter');
});

test('a prompt without headings: its first paragraph, the step opening dropped', () => {
  assert.equal(taskOf('Step U1d: long routes on big maps.\n\nFirst, before reading anything else')?.line, 'Long routes on big maps');
  assert.equal(taskOf('We are starting step U1b of ZombieRTS2: a vehicle route planner with\nreversing and three-point turns. Read first')?.line,
    'A vehicle route planner with reversing and three-point turns');
  assert.equal(taskOf('[Phase-T0 director]\n\nYou are the director. You review plans.')?.line, 'You are the director');
  assert.equal(taskOf('Install godot and startup a git repo.\r\n\r\nBe proactive.')?.line, 'Install godot and startup a git repo');
  assert.equal(taskOf('<!--\nMirrored\n-->\n\n[Z2 director → developer Z2a] reply-to: x\n\n- **Fix** the [guard](src/guard.ts) in `hooks.ts`')?.line,
    'Fix the guard in hooks.ts');
});

test('nothing to show gives no task', () => {
  for (const text of ['', '   ', '[Z2 director → developer Z2a] reply-to: x', '## Goal\n', '```\ncode\n```']) {
    assert.equal(taskOf(text), undefined, JSON.stringify(text));
  }
});

test('every task line is one bounded line of plain text', () => {
  const long = 'word '.repeat(200) + '`code` **bold** [link](x) # not a heading';
  const texts = ['001-director-developer', '022-director-developer', '039-director-auditor', '067-director-developer', 'charter'].map(prompt).concat(long);
  for (const text of texts) {
    const task = taskOf(text)!;
    assert.ok(task.line.length <= TASK_MAX, task.line);
    assert.doesNotMatch(task.line, /[\n`*[\]#]|undefined/);
  }
  assert.equal(clip('short', 10), 'short');
  assert.equal(clip('one two three four', 12), 'one two…');
});
