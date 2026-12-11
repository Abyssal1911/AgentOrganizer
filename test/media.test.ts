import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as vm from 'node:vm';

test('every webview script parses (tsc does not read media/)', () => {
  const media = path.join(__dirname, '..', '..', 'media');
  const scripts = fs.readdirSync(media).filter(f => f.endsWith('.js'));
  assert.ok(scripts.includes('board.js'));
  for (const name of scripts) {
    const file = path.join(media, name);
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }), name);
  }
});
