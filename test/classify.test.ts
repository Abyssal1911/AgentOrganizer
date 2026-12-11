import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, phaseOf } from '../src/classify';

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
  assert.deepEqual(detect('[Z2 director] You review plans. Step Z1 is done.'), { role: 'director', step: 'Z2' });
  assert.deepEqual(detect('[Z2 · auditor]\nCheck the phase.'), { role: 'auditor', step: 'Z2' });
  assert.deepEqual(detect('[Pasted text #1] Step Z1: build it'), { role: 'developer', step: 'Z1' });
});

test('steps group into phases', () => {
  assert.equal(phaseOf('U1c-fix'), 'U1');
  assert.equal(phaseOf('U1d-b'), 'U1');
  assert.equal(phaseOf('Z1'), 'Z1');
  assert.equal(phaseOf('C2b'), 'C2');
});
