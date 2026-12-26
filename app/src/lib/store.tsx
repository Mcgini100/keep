import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import { Album, Asset, requestPermissionsAsync } from 'expo-media-library';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import { AppState, PermissionsAndroid, Platform as RNPlatform } from 'react-native';

import { Engine, engineAvailable, type NetworkState } from '../../modules/keep-engine';
import { BACKUP_NAME, makeBackup, matchRestored, readBackup } from './backup';
import { friendlyError } from './errors';
import { Gear, isTransientError, shouldUpshift, SpeedSample } from './gears';
import type { ParsedLink } from './links';
import { finishedMessage, splitEntries } from './queue';
import { createSaver } from './saver';
import { clampConcurrency, DEFAULT_CONCURRENCY, nextToStart } from './scheduler';
import { ACTIVE, EngineState, Item, Kind, Quality, Settings } from './types';

// --------------------------------------------------------------------------- //
// State
// --------------------------------------------------------------------------- //

const STORAGE_KEY = 'keep/state/v2';
const ALBUM = 'Keep';
const DAY = 24 * 60 * 60 * 1000;
const SAVE_EVERY_MS = 1000;
/** Error details are long; keep enough to diagnose, not enough to bloat storage. */
const SAVED_DETAIL = 3000;
/** Android 10+: files can go to the shared Gallery and Music without a permission. */
export const canShareStorage = RNPlatform.OS === 'android' && Number(RNPlatform.Version) >= 29;

export const defaultSettings: Settings = {
  kind: 'video',
  quality: 'best',
  saveToPhotos: true,
  saveToMusic: true,
  singleCopy: true,
  wifiOnly: false,
  subtitles: false,
  finishedAlerts: true,
  shareStarts: true,
  haptics: true,
  watchClipboard: RNPlatform.OS === 'android',
  lastEngineUpdate: 0,
  concurrency: DEFAULT_CONCURRENCY,
  updateNotifications: true,
  skippedUpdate: 0,
};

type State = {
  hydrated: boolean;
  paused: boolean;
  items: Item[];
  settings: Settings;
  engine: EngineState;
  network: NetworkState;
};

type Action =
  | { type: 'hydrate'; state: Partial<State> }
  | { type: 'add'; items: Item[] }
  | { type: 'patch'; id: string; patch: Partial<Item> }
  | { type: 'progress'; id: string; patch: Partial<Item> }
  | { type: 'entries'; id: string; entries: number[] }
  | { type: 'restore'; items: Item[] }
  | { type: 'network'; network: NetworkState }
  | { type: 'remove'; ids: string[] }
  | { type: 'retry'; id: string }
  | { type: 'retryFailed' }
  | { type: 'clearFinished' }
  | { type: 'moveToTop'; id: string }
  | { type: 'pause'; paused: boolean }
  | { type: 'settings'; patch: Partial<Settings> }
  | { type: 'engine'; engine: Partial<EngineState> };

const initial: State = {
  hydrated: false,
  paused: false,
  items: [],
  settings: defaultSettings,
  engine: { status: engineAvailable ? 'starting' : 'unavailable', version: null },
  network: { online: true, wifi: true },
};

const reset = (it: Item): Item => ({
  ...it,
  status: 'pending',
  progress: 0,
  error: null,
  errorDetail: null,
  speed: null,
  preparing: false,
  gear: null,
  upshifted: false,
  downshifted: false,
});

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'hydrate':
      return { ...state, ...action.state, hydrated: true };
    case 'add':
      return { ...state, items: [...state.items, ...action.items] };
    case 'patch':
      return { ...state, items: state.items.map((it) => (it.id === action.id ? { ...it, ...action.patch } : it)) };
    case 'progress':
      // Late events from a cancelled job must not bring it back to life.
      return {
        ...state,
        items: state.items.map((it) =>
          it.id === action.id && ACTIVE.includes(it.status) ? { ...it, ...action.patch } : it,
        ),
      };
    case 'remove':
      return { ...state, items: state.items.filter((it) => !action.ids.includes(it.id)) };
    case 'entries':
      return { ...state, items: splitEntries(state.items, action.id, action.entries) };
    case 'restore': {
      const known = new Set(state.items.map((it) => it.id));
      return { ...state, items: [...state.items, ...action.items.filter((it) => !known.has(it.id))] };
    }
    case 'network':
      return { ...state, network: action.network };
    case 'retry':
      return { ...state, items: state.items.map((it) => (it.id === action.id ? reset(it) : it)) };
    case 'retryFailed':
      return {
        ...state,
        items: state.items.map((it) => (it.status === 'failed' || it.status === 'cancelled' ? reset(it) : it)),
      };
    case 'clearFinished':
      return { ...state, items: state.items.filter((it) => it.status !== 'failed' && it.status !== 'cancelled') };
    case 'moveToTop': {
      const target = state.items.find((it) => it.id === action.id);
      if (!target) return state;
      return { ...state, items: [target, ...state.items.filter((it) => it.id !== action.id)] };
    }
    case 'pause':
      return { ...state, paused: action.paused };
    case 'settings':
      return { ...state, settings: { ...state.settings, ...action.patch } };
    case 'engine':
      return { ...state, engine: { ...state.engine, ...action.engine } };
  }
}

// --------------------------------------------------------------------------- //
// Helpers
// --------------------------------------------------------------------------- //

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

type Saved = { saved: boolean; uri?: string; galleryUri?: string; size?: number };

/**
 * Copies a file to the phone's Gallery (video) or Music (audio). With
 * `singleCopy` the shared copy replaces the one inside Keep. The engine may
 * first re-encode a GIF-style clip so the Gallery can play it.
 */
async function saveShared(uri: string, kind: Kind, singleCopy: boolean): Promise<Saved> {
  if (canShareStorage) return { saved: true, ...(await Engine.saveToGallery(uri, kind, singleCopy)) };
  // Older Androids: videos only, and Keep holds on to its own copy.
  if (kind !== 'video') return { saved: false };
  const perm = await requestPermissionsAsync(true);
  if (!perm.granted) return { saved: false };
  const album = await Album.get(ALBUM);
  if (album) {
    await Asset.create(uri, album);
  } else {
    const asset = await Asset.create(uri);
    await Album.create(ALBUM, [asset], false);
  }
  return { saved: true };
}

/** Deletes a file wherever it lives. False when Android won't allow it. */
async function deleteFile(uri?: string | null): Promise<boolean> {
  if (!uri) return true;
  try {
    if (uri.startsWith('content://')) return await Engine.deleteMedia(uri);
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // Already gone.
  }
  return true;
}

/** Subtitle languages to embed: English, plus the phone's own language. */
function subtitleLanguages(): string {
  const own = Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0];
  return own && own !== 'en' ? `${own}.*,en.*` : 'en.*';
}

const isInside = (it: Item) => !!it.localUri?.startsWith('file://');

// --------------------------------------------------------------------------- //
// Context
// --------------------------------------------------------------------------- //

type Ctx = State & {
  /** Every download currently running, in queue order. */
  active: Item[];
  pending: Item[];
  finished: Item[];
  library: Item[];
  /** Waiting because Keep may only use Wi-Fi and the phone isn't on it. */
  waitingForWifi: boolean;
  /** Bytes held inside Keep that could live in the Gallery or Music instead. */
  insideBytes: number;
  enqueue: (links: ParsedLink[], kind: Kind, quality: Quality) => number;
  cancel: (id: string) => void;
  /** Removes items; for finished ones, also deletes the file. Resolves with how many files Android refused to delete. */
  remove: (ids: string[]) => Promise<number>;
  /** Takes finished items off the list and leaves their Gallery or Music copies alone. */
  forget: (ids: string[]) => void;
  retry: (id: string) => void;
  retryFailed: () => void;
  clearFinished: () => void;
  moveToTop: (id: string) => void;
  setPaused: (paused: boolean) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  updateEngine: () => Promise<void>;
  retryEngine: () => Promise<void>;
  saveItemToGallery: (item: Item) => Promise<void>;
  /** Moves every file still inside Keep out to the Gallery and Music. */
  moveOut: () => Promise<{ moved: number; failed: number }>;
  exportLibrary: () => Promise<{ count: number; failed: number }>;
  importLibrary: () => Promise<{ restored: number; missing: number } | null>;
  tap: (style?: 'light' | 'success' | 'error') => void;
};

const QueueContext = createContext<Ctx | null>(null);

export function QueueProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  // Ids of the downloads running right now. A ref, so the scheduler sees
  // changes immediately rather than on the next render.
  const running = useRef<Set<string>>(new Set());
  // Recent speed readings per running download, for automatic gear shifts.
  const speeds = useRef(new Map<string, SpeedSample[]>());
  // What has finished since the queue was last empty, for the notification.
  const tally = useRef<{ done: number; failed: number; title?: string | null }>({ done: 0, failed: 0 });

  // ---- persistence -------------------------------------------------------- //
  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (!raw) return dispatch({ type: 'hydrate', state: {} });
        const saved = JSON.parse(raw) as Partial<State>;
        // Anything mid-flight when the app closed starts again from the top.
        const items = (saved.items ?? []).map((it) => (ACTIVE.includes(it.status) ? reset(it) : it));
        dispatch({
          type: 'hydrate',
          state: {
            items,
            paused: saved.paused ?? false,
            settings: (() => {
              const settings = { ...defaultSettings, ...(saved.settings ?? {}) };
              return {
                ...settings,
                concurrency: clampConcurrency(settings.concurrency),
              };
            })(),
          },
        });
      } catch {
        dispatch({ type: 'hydrate', state: {} });
      }
    })();
  }, []);

  const saver = useRef(
    createSaver(() => {
      const { items, paused, settings } = stateRef.current;
      const slim = items.map((it) =>
        it.errorDetail && it.errorDetail.length > SAVED_DETAIL ? { ...it, errorDetail: it.errorDetail.slice(-SAVED_DETAIL) } : it,
      );
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ items: slim, paused, settings })).catch(() => {});
    }, SAVE_EVERY_MS),
  ).current;

  useEffect(() => {
    if (state.hydrated) saver.poke();
  }, [state.hydrated, state.items, state.paused, state.settings, saver]);

  // Leaving the app is the last safe moment to save.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s !== 'active' && saver.flush());
    return () => sub.remove();
  }, [saver]);

  // ---- network ------------------------------------------------------------ //
  useEffect(() => {
    dispatch({ type: 'network', network: Engine.networkState() });
    const sub = Engine.onNetwork((network) => dispatch({ type: 'network', network }));
    return () => sub?.remove();
  }, []);

  // ---- feedback ----------------------------------------------------------- //
  const tap = useCallback((style: 'light' | 'success' | 'error' = 'light') => {
    if (!stateRef.current.settings.haptics) return;
    if (style === 'light') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    else
      Haptics.notificationAsync(
        style === 'success' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error,
      ).catch(() => {});
  }, []);

  // ---- engine lifecycle --------------------------------------------------- //
  const updateEngine = useCallback(async () => {
    if (!engineAvailable) return;
    dispatch({ type: 'engine', engine: { status: 'updating', message: undefined } });
    try {
      const r = await Engine.update();
      dispatch({ type: 'engine', engine: { status: 'ready', version: r.version, message: r.updated ? 'Updated' : 'Up to date' } });
      dispatch({ type: 'settings', patch: { lastEngineUpdate: Date.now() } });
    } catch (e) {
      dispatch({ type: 'engine', engine: { status: 'ready', message: "Couldn't update. Check your connection." } });
    }
  }, []);

  const retryEngine = useCallback(async () => {
    if (!engineAvailable) return;
    dispatch({ type: 'engine', engine: { status: 'starting', message: undefined } });
    try {
      const r = await Engine.prepare();
      dispatch({ type: 'engine', engine: { version: r.version } });
      if (Date.now() - stateRef.current.settings.lastEngineUpdate > DAY) await updateEngine();
      else dispatch({ type: 'engine', engine: { status: 'ready' } });
    } catch (e) {
      dispatch({ type: 'engine', engine: { status: 'error', message: (e as Error).message } });
    }
  }, [updateEngine]);

  useEffect(() => {
    if (state.hydrated && engineAvailable) retryEngine();
  }, [state.hydrated, retryEngine]);

  useEffect(() => {
    const sub = Engine.onProgress((e) => {
      const patch: Partial<Item> = {
        status: e.phase === 'processing' ? 'processing' : 'downloading',
        preparing: e.phase === 'preparing',
        progress: e.progress,
      };
      if (e.speed !== undefined) patch.speed = e.speed;
      if (e.title) patch.title = e.title;
      if (e.thumbnail) patch.thumbnail = e.thumbnail;
      if (e.uploader) patch.uploader = e.uploader;
      if (e.duration) patch.duration = e.duration;
      if (e.expectedSize) patch.expectedSize = e.expectedSize;
      dispatch({ type: 'progress', id: e.id, patch });
      if (e.entries && e.entries.length > 1) dispatch({ type: 'entries', id: e.id, entries: e.entries });
    });
    return () => sub?.remove();
  }, []);

  // ---- the concurrent worker pool ---------------------------------------- //
  const process = useCallback(
    async (item: Item) => {
      running.current.add(item.id);
      const patch = (p: Partial<Item>) => dispatch({ type: 'patch', id: item.id, patch: p });
      const gear: Gear = item.gear ?? 'auto';
      speeds.current.delete(item.id);
      // A first attempt starts clean; any later one resumes the partial files.
      const fresh = !item.started;
      patch({ status: 'downloading', progress: 0, error: null, preparing: true, started: true });

      try {
        const res = await Engine.download(item.id, item.url, {
          kind: item.kind,
          quality: item.quality,
          service: item.platform,
          gear,
          fresh,
          entry: item.entry,
          subtitles: item.kind === 'video' && stateRef.current.settings.subtitles ? subtitleLanguages() : null,
        });

        // Still wanted? (It may have been cancelled in the last instant.)
        const now = stateRef.current.items.find((i) => i.id === item.id);
        if (!now || !ACTIVE.includes(now.status)) {
          void deleteFile(res.uri);
          return;
        }

        const { saveToPhotos, saveToMusic, singleCopy } = stateRef.current.settings;
        let copy: Saved = { saved: false };
        if (item.kind === 'video' ? saveToPhotos : saveToMusic) {
          try {
            copy = await saveShared(res.uri, item.kind, singleCopy);
          } catch {
            // The download itself is safe inside Keep; the library offers to save it again.
          }
        }

        patch({
          status: 'done',
          progress: 1,
          speed: null,
          preparing: false,
          localUri: copy.uri ?? res.uri,
          size: copy.size ?? res.size,
          title: res.title ?? now.title,
          thumbnail: res.thumbnail ?? now.thumbnail,
          uploader: res.uploader ?? now.uploader,
          duration: res.duration ?? now.duration,
          savedToPhotos: copy.saved,
          finishedAt: Date.now(),
        });
        tally.current.done += 1;
        tally.current.title = res.title ?? now.title;
        tap('success');
      } catch (e) {
        const err = e as Error & { code?: string };
        if (err.code === 'ERR_CANCELLED') return; // cancel / pause / gear change already set the status

        // A dropped connection is not a broken link. Shift down to Steady once and
        // carry on from where it stopped, instead of failing the download.
        const now = stateRef.current.items.find((i) => i.id === item.id);
        if (now && ACTIVE.includes(now.status) && !now.downshifted && gear !== 'steady' && isTransientError(err.message)) {
          patch({ status: 'pending', progress: 0, speed: null, preparing: false, gear: 'steady', downshifted: true });
          return;
        }
        dispatch({
          type: 'progress',
          id: item.id,
          patch: {
            status: 'failed',
            error: friendlyError(err.message, item.platform),
            errorDetail: err.message || null,
            speed: null,
            preparing: false,
          },
        });
        if (now && ACTIVE.includes(now.status)) tally.current.failed += 1;
        tap('error');
      } finally {
        running.current.delete(item.id);
        // Nudge the effect below to fill the free slot.
        dispatch({ type: 'patch', id: '__tick__', patch: {} });
      }
    },
    [tap],
  );

  const waitingForWifi = state.settings.wifiOnly && !state.network.wifi;

  /** Stops what is running and puts it back in the queue, keeping partial files. */
  const holdRunning = useCallback(() => {
    for (const id of [...running.current]) {
      dispatch({ type: 'progress', id, patch: { status: 'pending', progress: 0, speed: null, preparing: false } });
      Engine.cancel(id);
    }
  }, []);

  // Left Wi-Fi mid-download: stop before mobile data is spent.
  useEffect(() => {
    if (waitingForWifi) holdRunning();
  }, [waitingForWifi, holdRunning]);

  // Everything is done: say so if Keep isn't on screen to show it.
  useEffect(() => {
    if (!state.hydrated || running.current.size > 0) return;
    if (state.items.some((it) => it.status === 'pending' || ACTIVE.includes(it.status))) return;
    const { done, failed, title } = tally.current;
    const message = finishedMessage(done, failed, title);
    if (!message) return;
    tally.current = { done: 0, failed: 0 };
    if (state.settings.finishedAlerts && AppState.currentState !== 'active') {
      Engine.notifyFinished(message.title, message.text);
    }
  }, [state.hydrated, state.items, state.settings.finishedAlerts]);

  useEffect(() => {
    if (!state.hydrated || state.paused || waitingForWifi || !engineAvailable) return;
    if (state.engine.status !== 'ready') return;
    for (const next of nextToStart(state.items, running.current, state.settings.concurrency)) process(next);
  }, [state.hydrated, state.paused, waitingForWifi, state.items, state.engine.status, state.settings.concurrency, process]);

  // ---- actions ------------------------------------------------------------ //
  const enqueue = useCallback((links: ParsedLink[], kind: Kind, quality: Quality) => {
    const existing = new Set(
      stateRef.current.items.filter((i) => i.status !== 'done').map((i) => `${i.url}|${i.kind}`),
    );
    const items: Item[] = links
      .filter((l) => l.platform && !existing.has(`${l.url}|${kind}`))
      .map((l) => ({
        id: uid(),
        url: l.url,
        platform: l.platform!,
        kind,
        quality,
        status: 'pending',
        progress: 0,
        title: l.title,
        addedAt: Date.now(),
      }));
    if (items.length) dispatch({ type: 'add', items });
    return items.length;
  }, []);

  const saveItemToGallery = useCallback(async (item: Item) => {
    if (!item.localUri) throw new Error('The file is unavailable.');
    if (!isInside(item)) return; // The shared copy is the only copy.
    const res = await saveShared(item.localUri, item.kind, stateRef.current.settings.singleCopy);
    if (!res.saved) throw new Error('Gallery access was not granted.');
    dispatch({
      type: 'patch',
      id: item.id,
      patch: { savedToPhotos: true, ...(res.uri ? { localUri: res.uri } : {}), ...(res.size ? { size: res.size } : {}) },
    });
  }, []);

  /** Gives every library file a shared copy; returns where each one is. */
  const shareAll = useCallback(async (singleCopy: boolean) => {
    const shared = new Map<string, { uri: string; size?: number | null }>();
    let failed = 0;
    for (const item of stateRef.current.items.filter((it) => it.status === 'done' && it.localUri)) {
      if (!isInside(item)) {
        shared.set(item.id, { uri: item.localUri!, size: item.size });
        continue;
      }
      try {
        const res = await saveShared(item.localUri!, item.kind, singleCopy);
        if (!res.galleryUri) throw new Error('Not saved');
        shared.set(item.id, { uri: res.galleryUri, size: res.size });
        dispatch({ type: 'patch', id: item.id, patch: { savedToPhotos: true, localUri: res.uri, size: res.size } });
      } catch {
        failed += 1;
      }
    }
    return { shared, failed };
  }, []);

  const moveOut = useCallback(async () => {
    const before = stateRef.current.items.filter((it) => it.status === 'done' && isInside(it)).length;
    const { failed } = await shareAll(true);
    return { moved: before - failed, failed };
  }, [shareAll]);

  const exportLibrary = useCallback(async () => {
    const items = stateRef.current.items;
    const { shared, failed } = await shareAll(stateRef.current.settings.singleCopy);
    const { json, count } = makeBackup(items, shared, Date.now());
    if (count > 0) await Engine.writeBackup(BACKUP_NAME, json);
    return { count, failed };
  }, [shareAll]);

  const importLibrary = useCallback(async () => {
    const picked = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/*', 'application/octet-stream'], copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets?.length) return null;
    const items = readBackup(await new File(picked.assets[0].uri).text());
    // After a reinstall Android sees these as another app's files, so it asks first.
    const P = PermissionsAndroid.PERMISSIONS;
    await PermissionsAndroid.requestMultiple(
      Number(RNPlatform.Version) >= 33 ? [P.READ_MEDIA_VIDEO, P.READ_MEDIA_AUDIO] : [P.READ_EXTERNAL_STORAGE],
    );
    const found = matchRestored(items, await Engine.mediaSizes(items.map((it) => it.localUri!)));
    dispatch({ type: 'restore', items: found });
    return { restored: found.length, missing: items.length - found.length };
  }, []);

  // ---- automatic gear shifting ------------------------------------------ //
  // Shifting down happens in process() when a connection drops. Shifting up
  // happens here: a download that crawls in Auto restarts in Turbo, resuming
  // its partial file. Each item shifts up at most once, so it never oscillates.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const it of stateRef.current.items) {
        if (it.status !== 'downloading' || it.preparing || !running.current.has(it.id)) {
          speeds.current.delete(it.id);
          continue;
        }
        const samples = speeds.current.get(it.id) ?? [];
        samples.push({ at: now, speed: it.speed });
        while (samples.length > 40) samples.shift();
        speeds.current.set(it.id, samples);
        if (shouldUpshift(it.gear ?? 'auto', !!it.upshifted || !!it.downshifted, it.progress, samples, now)) {
          speeds.current.delete(it.id);
          dispatch({
            type: 'patch',
            id: it.id,
            patch: { gear: 'turbo', upshifted: true, status: 'pending', progress: 0, speed: null, preparing: false },
          });
          Engine.cancel(it.id);
        }
      }
    }, 2_000);
    return () => clearInterval(timer);
  }, []);

  const cancel = useCallback((id: string) => {
    dispatch({ type: 'patch', id, patch: { status: 'cancelled', speed: null, preparing: false } });
    Engine.cancel(id);
  }, []);

  const remove = useCallback(async (ids: string[]) => {
    const items = stateRef.current.items.filter((i) => ids.includes(i.id));
    for (const it of items) if (ACTIVE.includes(it.status)) Engine.cancel(it.id);
    dispatch({ type: 'remove', ids });
    const results = await Promise.all(items.filter((it) => it.status === 'done').map((it) => deleteFile(it.localUri)));
    return results.filter((ok) => !ok).length;
  }, []);

  const forget = useCallback((ids: string[]) => {
    for (const it of stateRef.current.items) {
      // A second copy inside Keep would be unreachable once the item is gone.
      if (ids.includes(it.id) && it.status === 'done' && isInside(it)) void deleteFile(it.localUri);
    }
    dispatch({ type: 'remove', ids });
  }, []);

  const setPaused = useCallback((paused: boolean) => {
    if (paused) holdRunning();
    dispatch({ type: 'pause', paused });
  }, [holdRunning]);

  // Buttons on the download notification.
  useEffect(() => {
    const sub = Engine.onNotificationAction(({ action }) => {
      if (action === 'pause') setPaused(true);
      else for (const id of [...running.current]) cancel(id);
    });
    return () => sub?.remove();
  }, [setPaused, cancel]);

  const value = useMemo<Ctx>(() => {
    const items = state.items;
    return {
      ...state,
      active: items.filter((i) => ACTIVE.includes(i.status)),
      pending: items.filter((i) => i.status === 'pending'),
      finished: items.filter((i) => i.status === 'failed' || i.status === 'cancelled'),
      library: items.filter((i) => i.status === 'done').sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)),
      waitingForWifi,
      insideBytes: items.reduce((n, i) => (i.status === 'done' && isInside(i) ? n + (i.size ?? 0) : n), 0),
      enqueue,
      cancel,
      remove,
      forget,
      retry: (id) => dispatch({ type: 'retry', id }),
      retryFailed: () => dispatch({ type: 'retryFailed' }),
      clearFinished: () => dispatch({ type: 'clearFinished' }),
      moveToTop: (id) => dispatch({ type: 'moveToTop', id }),
      setPaused,
      updateSettings: (patch) =>
        dispatch({
          type: 'settings',
          patch: patch.concurrency === undefined ? patch : { ...patch, concurrency: clampConcurrency(patch.concurrency) },
        }),
      updateEngine,
      retryEngine,
      saveItemToGallery,
      moveOut,
      exportLibrary,
      importLibrary,
      tap,
    };
  }, [state, waitingForWifi, enqueue, cancel, remove, forget, moveOut, exportLibrary, importLibrary, setPaused, updateEngine, retryEngine, saveItemToGallery, tap]);

  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}

export function useQueue(): Ctx {
  const ctx = useContext(QueueContext);
  if (!ctx) throw new Error('useQueue must be used inside <QueueProvider>');
  return ctx;
}
