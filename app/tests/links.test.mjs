import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLinks, detectPlatform } from '../src/lib/links.ts';

test('accepts a standard Instagram reel share with tracking parameters', () => {
  const links = extractLinks('Watch https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc');
  assert.equal(links.length, 1);
  assert.equal(links[0].platform, 'instagram');
  assert.equal(links[0].url, 'https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc');
});
test('normalizes mobile and short Instagram domains for the extractor', () => {
  for (const input of ['https://m.instagram.com/reel/Chunk8-jurw/', 'instagr.am/reel/Chunk8-jurw/']) {
    const [link] = extractLinks(input);
    assert.equal(link.url, 'https://www.instagram.com/reel/Chunk8-jurw/');
    assert.equal(link.platform, 'instagram');
  }
});
test('deduplicates different Instagram share variants', () => {
  assert.equal(extractLinks('instagr.am/reel/Chunk8-jurw/ https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc').length, 1);
});
test('does not recognize unrelated or spoofed hosts', () => {
  assert.equal(detectPlatform('https://instagram.com.example.org/reel/Chunk8-jurw/'), null);
});
test('recognizes X and Twitter post links and normalizes them to x.com', () => {
  const inputs = [
    'https://twitter.com/NASA/status/1790000000000000000',
    'https://mobile.twitter.com/NASA/status/1790000000000000000?s=20',
    'x.com/NASA/status/1790000000000000000',
    'https://www.x.com/i/web/status/1790000000000000000',
  ];
  for (const input of inputs) {
    const [link] = extractLinks(input);
    assert.equal(link.platform, 'x', input);
    assert.match(link.url, /^https:\/\/x\.com\//);
  }
  assert.equal(extractLinks(inputs.join('\n')).length, 1);
});
test('keeps separate videos within one X post', () => {
  const links = extractLinks('x.com/a/status/123/video/1 x.com/a/status/123/video/2 x.com/a/status/123');
  assert.equal(links.length, 2);
});
test('does not treat profiles, other hosts or look-alikes as X posts', () => {
  assert.equal(detectPlatform('https://x.com/NASA'), null);
  assert.equal(detectPlatform('https://x.com.evil.example/a/status/1'), null);
  assert.equal(extractLinks('see netflix.com/a/status/123').length, 0);
});

test('recognizes Facebook video links in their common shapes', () => {
  const cases = [
    'https://www.facebook.com/watch/?v=1234567890',
    'https://m.facebook.com/watch?v=1234567890&ref=sharing',
    'https://www.facebook.com/NASA/videos/1234567890/',
    'https://www.facebook.com/NASA/videos/moon-landing/1234567890/',
    'https://www.facebook.com/reel/1234567890',
    'https://www.facebook.com/share/v/1AbCdEfGh/',
    'https://www.facebook.com/share/r/1AbCdEfGh/',
    'https://fb.watch/aBcD12_-/',
    'https://www.facebook.com/video.php?v=1234567890',
    'https://www.facebook.com/story.php?story_fbid=1234567890&id=4',
    'https://www.facebook.com/groups/123/permalink/1234567890/',
    'https://web.facebook.com/NASA/posts/pfbid0abc',
    'facebook.com/reel/1234567890',
  ];
  for (const input of cases) {
    const [link] = extractLinks(input);
    assert.equal(link?.platform, 'facebook', input);
  }
});

test('sends every Facebook host to www.facebook.com, except fb.watch', () => {
  for (const host of ['m.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'facebook.com', 'fb.com']) {
    const [link] = extractLinks(`https://${host}/reel/1234567890`);
    assert.equal(link.url, 'https://www.facebook.com/reel/1234567890', host);
  }
  assert.equal(extractLinks('https://fb.watch/aBcD12_-/')[0].url, 'https://fb.watch/aBcD12_-/');
});

test('treats the same Facebook video pasted different ways as one', () => {
  const text = [
    'https://www.facebook.com/watch/?v=1234567890',
    'https://m.facebook.com/watch?v=1234567890',
    'https://www.facebook.com/NASA/videos/1234567890/',
    'https://www.facebook.com/reel/1234567890',
  ].join('\n');
  assert.equal(extractLinks(text).length, 1);
});

test('does not treat Facebook profiles, the feed or look-alikes as videos', () => {
  assert.equal(detectPlatform('https://www.facebook.com/NASA'), null);
  assert.equal(detectPlatform('https://www.facebook.com/'), null);
  assert.equal(detectPlatform('https://www.facebook.com/watch/'), null);
  assert.equal(detectPlatform('https://facebook.com.evil.example/reel/123'), null);
  assert.equal(extractLinks('see notfacebook.com/reel/123').length, 0);
});
test('recognizes TikTok videos and short links, not profiles or photo posts', () => {
  const p = (u) => extractLinks(u)[0];
  assert.deepEqual(p('https://m.tiktok.com/@some.one/video/7123456789012345678?lang=en'), { url: 'https://www.tiktok.com/@some.one/video/7123456789012345678?lang=en', platform: 'tiktok' });
  assert.equal(p('Watch vm.tiktok.com/ZMabc123/ now').platform, 'tiktok');
  assert.equal(p('https://www.tiktok.com/t/ZTabc123/').platform, 'tiktok');
  assert.equal(p('https://www.tiktok.com/@some.one').platform, null);
  assert.equal(p('https://www.tiktok.com/@some.one/photo/7123456789012345678').platform, null);
  assert.equal(p('https://tiktok.com.evil.example/@a/video/1').platform, null);
  assert.equal(extractLinks('https://vm.tiktok.com/ZMabc123/ https://vm.tiktok.com/ZMABC123/').length, 2);
});
test('a playlist link is a playlist; a video opened from one is still a video', () => {
  const [list] = extractLinks('https://www.youtube.com/playlist?list=PLabcdefghijk');
  assert.equal(list.playlist, true);
  assert.equal(list.platform, null);
  const [video] = extractLinks('https://www.youtube.com/watch?v=abcdefghijk&list=PLabcdefghijk');
  assert.equal(video.platform, 'youtube');
  assert.equal(video.playlist, undefined);
  assert.equal(extractLinks('https://youtube.com/playlist?list=PLaaaaaaaaaaa https://youtube.com/playlist?list=PLbbbbbbbbbbb').length, 2);
});
