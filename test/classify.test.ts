import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { detect, parseHeader, phaseOf, promptStep } from '../src/classify';

test('the owner\'s real openings', () => {
  assert.deepEqual(detect('Step Z1: zombies in flat arrays, spawn points.'), { role: 'developer', step: 'Z1' });
  assert.deepEqual(detect('We are starting step C2b of ZombieRTS2: pathfinding.'), { role: 'developer', step: 'C2b' });
  assert.deepEqual(detect('Step U1c-fix: test integrity and small cleanups.'), { role: 'developer', step: 'U1c-fix' });
  assert.deepEqual(detect('Step U1c-fix: cleanups the U1c audit asked for.'), { role: 'developer', step: 'U1c-fix' });
  assert.deepEqual(detect('You are the director/advisor for ZombieRTS2. ... tank pivot step (U1e) ... U1d audit'), { role: 'director' });
  assert.deepEqual(detect('I want you to do an audit for step U1d. We are currently...'), { role: 'auditor', step: 'U1d' });
  assert.deepEqual(detect('Install godot and startup a git repo'), { role: 'other' });
});

test('an explicit tag wins', () => {
  assert.deepEqual(detect('[Z2 director] You review plans. Step Z1 is done.'), { role: 'director', phase: 'Z2', step: 'Z2', tagged: true });
  assert.deepEqual(detect('[Z2 · auditor]\nCheck the phase.'), { role: 'auditor', phase: 'Z2', step: 'Z2', tagged: true });
  assert.deepEqual(detect('[Pasted text #1] Step Z1: build it'), { role: 'developer', step: 'Z1' });
  assert.deepEqual(detect('[Z1] notes'), { role: 'other', step: 'Z1' });
});

test('any phase name, without a leading "Phase"', () => {
  assert.deepEqual(detect('[Phase-T0 director]\nYou are the director.'), { role: 'director', phase: 'T0', step: 'T0', tagged: true });
  assert.deepEqual(detect('[Relay sandbox developer] Build it.'), { role: 'developer', phase: 'Relay sandbox', step: 'Relay sandbox', tagged: true });
  assert.equal(phaseOf('Phase-T0'), 'T0');
  assert.equal(phaseOf('Relay sandbox'), 'Relay sandbox');
});

test('a relay header places the chat as its recipient', () => {
  const link = 'agent-host-session://ahp-session/1f0c2d3e-0000-4000-8000-000000000000';
  const text = `[Z2 director → developer] reply-to: ${link}\nStep Z2a: spawn points.`;
  assert.deepEqual(detect(text), { role: 'developer', phase: 'Z2', step: 'Z2', tagged: true });
  assert.deepEqual(parseHeader(text), { phase: 'Z2', from: 'director', to: 'developer', replyTo: link });
  assert.deepEqual(parseHeader('[Phase-T0 developer -> director] Plan: ...'), { phase: 'T0', from: 'developer', to: 'director', replyTo: undefined });
  assert.equal(parseHeader('Plan: no header'), undefined);
});

test('steps group into phases', () => {
  assert.equal(phaseOf('U1c-fix'), 'U1');
  assert.equal(phaseOf('U1d-b'), 'U1');
  assert.equal(phaseOf('Z1'), 'Z1');
  assert.equal(phaseOf('C2b'), 'C2');
});

test('every header this phase sent (the v0.6.0 format) still parses as before', () => {
  const lines = fs.readFileSync(path.join(__dirname, '..', '..', 'test', 'fixtures', 'a2-headers.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 24);
  for (const line of lines) {
    const [, from, to, link] = /^\[A2 (\w+) → (\w+)\] reply-to: (\S+)$/.exec(line)!;
    assert.deepEqual(parseHeader(line), { phase: 'A2', from, to, replyTo: link }, line);
    assert.deepEqual(detect(line), { role: to, phase: 'A2', step: 'A2', tagged: true }, line);
  }
});

test('the step code (or the auditor\'s number) follows the role of the chat doing the step', () => {
  const link = 'agent-host-session://ahp-session/1f0c2d3e-0000-4000-8000-000000000000';
  assert.deepEqual(parseHeader(`[A2 director → developer A2c] reply-to: ${link}`), { phase: 'A2', from: 'director', to: 'developer', step: 'A2c', replyTo: link });
  assert.deepEqual(parseHeader(`[A2 developer A2c → director] reply-to: ${link}`), { phase: 'A2', from: 'developer', to: 'director', step: 'A2c', replyTo: link });
  assert.deepEqual(parseHeader('[A2 auditor 2 -> director] Audit 2 done'), { phase: 'A2', from: 'auditor', to: 'director', step: '2', replyTo: undefined });
  assert.deepEqual(parseHeader('[Phase-T0 director → developer T0a-fix]'), { phase: 'T0', from: 'director', to: 'developer', step: 'T0a-fix', replyTo: undefined });
  assert.deepEqual(parseHeader('[Relay sandbox developer s1 → director]'), { phase: 'Relay sandbox', from: 'developer', to: 'director', step: 's1', replyTo: undefined });
  assert.deepEqual(detect(`[A2 director → developer A2c] reply-to: ${link}\nBuild it.`), { role: 'developer', phase: 'A2', step: 'A2c', tagged: true });
  assert.deepEqual(detect('[A2 director → auditor 2] reply-to: x'), { role: 'auditor', phase: 'A2', step: '2', tagged: true });
  assert.equal(phaseOf('A2c'), 'A2');
});

test('a quick step\'s "-quick" code parses everywhere a step code does', () => {
  assert.deepEqual(parseHeader('[A2 director → developer A2g-quick] reply-to: x'), { phase: 'A2', from: 'director', to: 'developer', step: 'A2g-quick', replyTo: 'x' });
  assert.deepEqual(parseHeader('[A2 developer A2g-quick → director] reply-to: x'), { phase: 'A2', from: 'developer', to: 'director', step: 'A2g-quick', replyTo: 'x' });
  assert.equal(promptStep('Step A2g-quick: fix a typo.'), 'A2g-quick');
  assert.deepEqual(detect('Step A2g-quick: fix a typo.'), { role: 'developer', step: 'A2g-quick' });
  assert.equal(phaseOf('A2g-quick'), 'A2');
});

test('a later prompt starts a new step: "Step X:" or a header with a code', () => {
  assert.equal(promptStep('Step U1d-b: long routes, second try.'), 'U1d-b');
  assert.equal(promptStep('[A2 director → developer A2d] reply-to: x\nStep A2d: polish.'), 'A2d');
  assert.equal(promptStep('[A2 director → developer] reply-to: x\nPlan approved.'), undefined);
  assert.equal(promptStep('Looks good. The next step U2 comes later.'), undefined);
});
