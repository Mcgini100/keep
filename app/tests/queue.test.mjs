import assert from 'node:assert/strict';
import test from 'node:test';
import { arrange, finishedMessage, splitEntries } from '../src/lib/queue.ts';

const item = (id, extra = {}) => ({ id, status: 'pending', url: `u${id}`, platform: 'instagram', kind: 'video', quality: 'best', progress: 0, addedAt: 0, ...extra });

test('a post with several videos queues each one, right behind the first', () => {
  const out = splitEntries([item('a', { status: 'downloading' }), item('b')], 'a', [1, 3, 4]);
  assert.deepEqual(out.map((i) => [i.id, i.entry, i.status]), [['a', 1, 'downloading'], ['a-3', 3, 'pending'], ['a-4', 4, 'pending'], ['b', undefined, 'pending']]);
});
test('splitting twice adds nothing', () => {
  const once = splitEntries([item('a')], 'a', [1, 2]);
  assert.deepEqual(splitEntries(once, 'a', [1, 2]), once);
  assert.equal(splitEntries([item('a')], 'missing', [1, 2]).length, 1);
  assert.equal(splitEntries([item('a')], 'a', [1]).length, 1);
});
test('finished message covers success, failure and both', () => {
  assert.equal(finishedMessage(0, 0), null);
  assert.equal(finishedMessage(1, 0, 'Rain').title, 'Rain');
  assert.match(finishedMessage(3, 1).title, /3 downloads/);
  assert.match(finishedMessage(3, 1).text, /1 didn/);
  assert.match(finishedMessage(0, 2).title, /2 downloads didn/);
});
test('library search, filter and sort', () => {
  const lib = [
    item('1', { title: 'Morning rain', uploader: 'Tariro', size: 5, finishedAt: 1 }),
    item('2', { title: 'Ambient set', kind: 'audio', size: 9, finishedAt: 3 }),
    item('3', { title: 'Zebra crossing', size: 7, finishedAt: 2 }),
  ];
  const ids = (o) => arrange(lib, { kind: 'all', query: '', sort: 'newest', ...o }).map((i) => i.id).join('');
  assert.equal(ids({}), '231');
  assert.equal(ids({ sort: 'name' }), '213');
  assert.equal(ids({ sort: 'largest' }), '231');
  assert.equal(ids({ kind: 'audio' }), '2');
  assert.equal(ids({ query: 'tariro RAIN' }), '1');
});
