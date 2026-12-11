import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parseHeader, phaseOf } from '../src/classify';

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
  assert.deepEqual(detect('[Z2 director] You review plans. Step Z1 is done.'), { role: 'director', step: 'Z2', tagged: true });
  assert.deepEqual(detect('[Z2 · auditor]\nCheck the phase.'), { role: 'auditor', step: 'Z2', tagged: true });
  assert.deepEqual(detect('[Pasted text #1] Step Z1: build it'), { role: 'developer', step: 'Z1' });
  assert.deepEqual(detect('[Z1] notes'), { role: 'other', step: 'Z1' });
});

test('any phase name, without a leading "Phase"', () => {
  assert.deepEqual(detect('[Phase-T0 director]\nYou are the director.'), { role: 'director', step: 'T0', tagged: true });
  assert.deepEqual(detect('[Relay sandbox developer] Build it.'), { role: 'developer', step: 'Relay sandbox', tagged: true });
  assert.equal(phaseOf('Phase-T0'), 'T0');
  assert.equal(phaseOf('Relay sandbox'), 'Relay sandbox');
});

test('a relay header places the chat as its recipient', () => {
  const link = 'agent-host-session://ahp-session/1f0c2d3e-0000-4000-8000-000000000000';
  const text = `[Z2 director → developer] reply-to: ${link}\nStep Z2a: spawn points.`;
  assert.deepEqual(detect(text), { role: 'developer', step: 'Z2', tagged: true });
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
