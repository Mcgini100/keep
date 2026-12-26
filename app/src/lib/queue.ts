import type { Item } from './types';

/**
 * A post turned out to hold several videos. The item that found out keeps the
 * first; the rest join the queue right behind it, each with its own progress.
 */
export function splitEntries(items: readonly Item[], id: string, entries: readonly number[]): Item[] {
  const at = items.findIndex((it) => it.id === id);
  if (at < 0 || entries.length < 2 || items[at].entry) return items as Item[];
  const source = items[at];
  const known = new Set(items.map((it) => it.id));
  const siblings = entries
    .slice(1)
    .map((entry): Item => ({
      id: `${id}-${entry}`,
      url: source.url,
      platform: source.platform,
      kind: source.kind,
      quality: source.quality,
      status: 'pending',
      progress: 0,
      title: source.title,
      addedAt: source.addedAt,
      entry,
    }))
    .filter((it) => !known.has(it.id));
  return [...items.slice(0, at), { ...source, entry: entries[0] }, ...siblings, ...items.slice(at + 1)];
}

/** What the "queue finished" notification says, or null when there's nothing to tell. */
export function finishedMessage(done: number, failed: number, title?: string | null): { title: string; text: string } | null {
  if (done + failed === 0) return null;
  if (done === 0) return { title: failed === 1 ? 'A download didn’t finish' : `${failed} downloads didn’t finish`, text: 'Open Keep to see why.' };
  const failedNote = failed ? `${failed} didn’t finish. Open Keep to see why.` : 'Saved in your library.';
  return { title: done === 1 ? title || 'Download finished' : `${done} downloads finished`, text: failedNote };
}

export type Sort = 'newest' | 'name' | 'largest';

/** The library as the user asked to see it. */
export function arrange(items: readonly Item[], opts: { kind: 'all' | Item['kind']; query: string; sort: Sort }): Item[] {
  const words = opts.query.toLowerCase().split(/\s+/).filter(Boolean);
  const out = items.filter((it) => {
    if (opts.kind !== 'all' && it.kind !== opts.kind) return false;
    const hay = `${it.title ?? ''} ${it.uploader ?? ''} ${it.url} ${it.platform}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  if (opts.sort === 'name') return out.sort((a, b) => (a.title ?? a.url).localeCompare(b.title ?? b.url));
  if (opts.sort === 'largest') return out.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
  return out.sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
}
