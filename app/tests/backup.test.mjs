import assert from 'node:assert/strict';
import test from 'node:test';
import { makeBackup, matchRestored, readBackup } from '../src/lib/backup.ts';

const done = (id, extra = {}) => ({ id, status: 'done', url: `u${id}`, platform: 'x', kind: 'video', quality: 'best', progress: 1, addedAt: 0, size: 10, localUri: `file:///${id}.mp4`, ...extra });
const uri = (n) => `content://media/external/video/media/${n}`;

test('round trip points every item at its shared copy, with that copy’s size', () => {
  const { json, count } = makeBackup([done('a'), done('b'), done('c', { status: 'failed' })], new Map([['a', { uri: uri(1), size: 12 }], ['c', { uri: uri(3) }]]), 5);
  assert.equal(count, 1);
  const [a] = readBackup(json);
  assert.equal(a.localUri, uri(1));
  assert.equal(a.size, 12);
});
test('rejects other files and drops items that point elsewhere', () => {
  assert.throws(() => readBackup('nope'), /isn’t a Keep/);
  assert.throws(() => readBackup('{"items":[]}'), /isn’t a Keep/);
  assert.throws(() => readBackup('null'), /isn’t a Keep/);
  const json = JSON.stringify({ app: 'keep', version: 1, items: [null, done('a'), done('b', { localUri: 'content://com.other/1' }), done('c', { localUri: uri(1) })] });
  assert.deepEqual(readBackup(json).map((i) => i.id), ['c']);
});
test('only restores files that are present and unchanged', () => {
  assert.deepEqual(matchRestored([done('a'), done('b'), done('c')], [10, -1, 99]).map((i) => i.id), ['a']);
});
