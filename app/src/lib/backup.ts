import type { Item } from './types';

/**
 * A backup lists the library; the files themselves stay in the Gallery and
 * Music, which survive uninstalling Keep. It holds no sign-ins.
 */
export const BACKUP_NAME = 'keep-library.json';

type Backup = { app: 'keep'; version: 1; exportedAt: number; items: Item[] };

/** `shared` maps an item's id to its copy outside Keep and that copy's size; items without one can't be restored. */
export function makeBackup(items: readonly Item[], shared: ReadonlyMap<string, { uri: string; size?: number | null }>, now: number): { json: string; count: number } {
  const kept = items
    .filter((it) => it.status === 'done' && shared.has(it.id))
    .map((it) => {
      const copy = shared.get(it.id)!;
      return { ...it, localUri: copy.uri, size: copy.size ?? it.size, savedToPhotos: true, errorDetail: null };
    });
  const backup: Backup = { app: 'keep', version: 1, exportedAt: now, items: kept };
  return { json: JSON.stringify(backup), count: kept.length };
}

/** Reads a backup, trusting nothing: the file sat in a folder other apps can write to. */
export function readBackup(json: string): Item[] {
  let data: Partial<Backup>;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('That file isn’t a Keep library backup.');
  }
  if (data?.app !== 'keep' || data.version !== 1 || !Array.isArray(data.items)) {
    throw new Error('That file isn’t a Keep library backup.');
  }
  return data.items.filter(
    (it) =>
      !!it &&
      typeof it.id === 'string' &&
      typeof it.url === 'string' &&
      it.status === 'done' &&
      (it.kind === 'video' || it.kind === 'audio') &&
      typeof it.localUri === 'string' &&
      it.localUri.startsWith('content://media/'),
  );
}

/** Keeps only the items whose file is still there and is the same file. */
export function matchRestored(items: readonly Item[], sizes: readonly number[]): Item[] {
  return items.filter((it, i) => sizes[i] > 0 && (!it.size || it.size === sizes[i]));
}
