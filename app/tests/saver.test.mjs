import assert from 'node:assert/strict';
import test from 'node:test';
import { createSaver } from '../src/lib/saver.ts';

test('keeps saving while changes never stop', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let saves = 0;
  const saver = createSaver(() => saves++, 1000);
  for (let ms = 0; ms < 20_000; ms += 100) { saver.poke(); t.mock.timers.tick(100); }
  assert.ok(saves >= 18, `saved ${saves} times`);
});
test('flush saves waiting changes once, and only if there are any', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let saves = 0;
  const saver = createSaver(() => saves++, 1000);
  saver.flush();
  assert.equal(saves, 0);
  saver.poke(); saver.flush(); t.mock.timers.tick(5000);
  assert.equal(saves, 1);
});
