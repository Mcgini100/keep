import assert from 'node:assert/strict';
import test from 'node:test';
import { whatsNew } from '../src/lib/notes.ts';

test('reads only the What’s new bullets', () => {
  assert.deepEqual(whatsNew("## What's new\n- Share to Keep\n- Wi-Fi only\n\n## Install\n- not this"), ['Share to Keep', 'Wi-Fi only']);
  assert.deepEqual(whatsNew("## What's new\r\n- One\r\n"), ['One']);
});
test('older releases without that section show nothing', () => {
  assert.deepEqual(whatsNew('Install on Android: download keep.apk'), []);
  assert.deepEqual(whatsNew(null), []);
});
