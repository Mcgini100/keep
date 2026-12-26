export type Platform = 'youtube' | 'instagram' | 'x' | 'facebook' | 'tiktok';

export type ParsedLink = {
  url: string;
  platform: Platform | null;
  /** A whole YouTube playlist: not a download itself, but a list to add from. */
  playlist?: boolean;
  title?: string | null;
};

const YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const IG_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am']);
const IG_PATH = /^\/(?:[\w.]+\/)?(p|reel|reels|tv|stories)\/[\w\-.]+/i;
const X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);
// /<user>/status/<id>, /i/status/<id>, /i/web/status/<id>, optionally /video/1 or /photo/1.
const X_PATH = /^\/(?:[\w]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d+)/i;

const FB_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'mbasic.facebook.com',
  'touch.facebook.com',
  'fb.com',
  'www.fb.com',
  'fb.watch',
]);
// Paths that can hold a video. Profiles, pages and the home feed can't.
const FB_PATH =
  /^\/(?:reel\/\d+|share\/[rv]\/[\w-]+|[^/]+\/videos\/|[^/]+\/posts\/|groups\/[^/]+\/(?:permalink|posts)\/\d+)/i;
// Paths that need a query parameter to point at one video.
const FB_QUERY_PATH = /^\/(?:watch(?:\/live)?\/?|video\.php|story\.php|permalink\.php)$/i;
const FB_QUERY = /[?&](?:v|story_fbid)=\d+/i;

const TT_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com']);
const TT_SHORT_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com']);
// Photo slideshows (/photo/<id>) hold no video.
const TT_PATH = /^\/(?:@[\w.-]*\/video\/\d+|t\/\w+)/i;

// Anything that looks like a link, with or without a scheme.
// The lookbehind stops "netflix.com/…" from being read as "x.com/…".
const URL_PATTERN =
  /(?<![\w.-])(?:https?:\/\/)?(?:www\.|m\.|music\.|mobile\.|web\.|mbasic\.|touch\.|vm\.|vt\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com|instagram\.com|instagr\.am|twitter\.com|x\.com|facebook\.com|fb\.watch|fb\.com|tiktok\.com)\/[^\s<>"'，、]+|https?:\/\/[^\s<>"']+/gi;

function hostAndPath(url: string): { host: string; path: string } | null {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url);
  if (!m) return null;
  return { host: m[1].toLowerCase(), path: m[2] || '/' };
}

export function detectPlatform(url: string): Platform | null {
  const hp = hostAndPath(url);
  if (!hp) return null;
  if (YT_HOSTS.has(hp.host)) {
    if (hp.host.endsWith('youtu.be')) return hp.path.length > 1 ? 'youtube' : null;
    if (/^\/(watch|shorts\/|live\/|embed\/|v\/)/.test(hp.path)) return 'youtube';
    return null;
  }
  if (IG_HOSTS.has(hp.host)) return IG_PATH.test(hp.path) ? 'instagram' : null;
  if (X_HOSTS.has(hp.host)) return X_PATH.test(hp.path) ? 'x' : null;
  if (FB_HOSTS.has(hp.host)) {
    if (hp.host === 'fb.watch') return hp.path.length > 1 ? 'facebook' : null;
    if (FB_PATH.test(hp.path)) return 'facebook';
    if (FB_QUERY_PATH.test(hp.path) && FB_QUERY.test(url)) return 'facebook';
    return null;
  }
  if (TT_SHORT_HOSTS.has(hp.host)) return hp.path.length > 1 ? 'tiktok' : null;
  if (TT_HOSTS.has(hp.host)) return TT_PATH.test(hp.path) ? 'tiktok' : null;
  return null;
}

/** youtube.com/playlist?list=…; a video opened from a playlist is still one video. */
export function isPlaylist(url: string): boolean {
  const hp = hostAndPath(url);
  return !!hp && YT_HOSTS.has(hp.host) && /^\/playlist\/?$/.test(hp.path) && /[?&]list=[\w-]+/.test(url);
}

function clean(raw: string): string {
  let url = raw.trim().replace(/[)\].,;!?]+$/, '');
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  // yt-dlp's Instagram extractor expects the canonical host. Keep accepts
  // mobile and short-domain shares, so normalize them before queueing.
  url = url.replace(/^https?:\/\/(?:m\.instagram\.com|instagr\.am)(?=\/|[?#]|$)/i, 'https://www.instagram.com');
  // Twitter and X share one extractor; send every variant to x.com.
  url = url.replace(/^https?:\/\/(?:(?:www|mobile)\.)?(?:twitter|x)\.com(?=\/|[?#]|$)/i, 'https://x.com');
  // Facebook's mobile and lite hosts serve the same videos; use the main one.
  url = url.replace(
    /^https?:\/\/(?:(?:www|m|web|mbasic|touch)\.)?(?:facebook|fb)\.com(?=\/|[?#]|$)/i,
    'https://www.facebook.com',
  );
  // yt-dlp only knows TikTok's www host.
  url = url.replace(/^https?:\/\/(?:m\.)?tiktok\.com(?=\/)/i, 'https://www.tiktok.com');
  return url;
}

/** Canonical key used to spot the same video pasted twice. */
export function linkKey(url: string): string {
  const list = isPlaylist(url) && /[?&]list=([\w-]+)/.exec(url);
  if (list) return `ytlist:${list[1]}`;
  const yt =
    /(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([\w-]{11})/i.exec(url);
  if (yt) return `yt:${yt[1]}`;
  const ig = /instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)/i.exec(url);
  if (ig) return `ig:${ig[1]}`;
  // A post can hold several videos; /video/2 is a different file from /video/1.
  const x = /(?:twitter|x)\.com\/(?:[\w]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d+)(?:\/(?:video|photo)\/(\d+))?/i.exec(url);
  if (x) return x[2] && x[2] !== '1' ? `x:${x[1]}/${x[2]}` : `x:${x[1]}`;
  const fb =
    /facebook\.com\/(?:reel\/|[^/?#]+\/videos\/(?:[^/?#]+\/)?|watch\/?\?(?:[^#]*&)?v=|video\.php\?(?:[^#]*&)?v=)(\d+)/i.exec(url);
  if (fb) return `fb:${fb[1]}`;
  const fbShare = /(?:facebook\.com\/share\/[rv]|fb\.watch)\/([\w-]+)/i.exec(url);
  if (fbShare) return `fb:share:${fbShare[1]}`;
  const tt = /tiktok\.com\/@[\w.-]*\/video\/(\d+)/i.exec(url);
  if (tt) return `tt:${tt[1]}`;
  // Short codes are case-sensitive.
  const ttShort = /tiktok\.com\/(?:t\/)?(\w+)\/?(?:[?#]|$)/i.exec(url);
  if (ttShort) return `tt:short:${ttShort[1]}`;
  return url.toLowerCase();
}

/** Pull every link out of free text — one per line, comma separated, or mixed with prose. */
export function extractLinks(text: string): ParsedLink[] {
  const matches = text.match(URL_PATTERN) ?? [];
  const seen = new Set<string>();
  const out: ParsedLink[] = [];
  for (const raw of matches) {
    const url = clean(raw);
    const key = linkKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(isPlaylist(url) ? { url, platform: null, playlist: true } : { url, platform: detectPlatform(url) });
  }
  return out;
}

export function prettyUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.|m\.)?/i, '').replace(/\/$/, '');
}
