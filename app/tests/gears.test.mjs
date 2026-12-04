import assert from 'node:assert/strict';
import test from 'node:test';
import { isTransientError, shouldUpshift, SLOW_FOR_MS } from '../src/lib/gears.ts';

const crawl = (speed, start = 0, every = 2000, until = SLOW_FOR_MS + 2000) => {
  const out = [];
  for (let t = start; t <= until; t += every) out.push({ at: t, speed });
  return out;
};
const now = SLOW_FOR_MS + 2000;

test('shifts up after crawling for the full window', () => {
  assert.equal(shouldUpshift('auto', false, 0.1, crawl(100 * 1024), now), true);
});
test('does not shift up on a fast download', () => {
  assert.equal(shouldUpshift('auto', false, 0.1, crawl(3 * 1024 * 1024), now), false);
});
test('waits for a full window of evidence', () => {
  assert.equal(shouldUpshift('auto', false, 0.1, crawl(1024, 15000), now), false);
});
test('shifts at most once, never from Steady or Turbo, never near the end', () => {
  const slow = crawl(1024);
  assert.equal(shouldUpshift('auto', true, 0.1, slow, now), false);
  assert.equal(shouldUpshift('steady', false, 0.1, slow, now), false);
  assert.equal(shouldUpshift('turbo', false, 0.1, slow, now), false);
  assert.equal(shouldUpshift('auto', false, 0.8, slow, now), false);
});
test('treats missing speed readings as crawling', () => {
  assert.equal(shouldUpshift('auto', false, 0, crawl(null), now), true);
});

test('network failures are transient', () => {
  for (const m of [
    'ERROR: Read timed out.',
    'Connection reset by peer',
    'ERROR: unable to download video data: HTTP Error 503: Service Unavailable',
    'ERROR: fragment 12 not found, unable to continue; giving up after 10 fragment retries',
    'IncompleteRead(1024 bytes read)',
  ]) assert.equal(isTransientError(m), true, m);
});
test('broken links are not transient', () => {
  for (const m of [
    'ERROR: [twitter] 123: No video could be found in this tweet',
    'ERROR: Private video. Sign in if you\'ve been granted access',
    'ERROR: Unsupported URL: https://example.com',
    'HTTP Error 404: Not Found',
    null,
  ]) assert.equal(isTransientError(m), false, String(m));
});
