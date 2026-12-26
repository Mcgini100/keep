import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type EnginePhase = 'preparing' | 'downloading' | 'processing';

export type ProgressEvent = {
  id: string;
  phase: EnginePhase;
  progress: number; // 0..1
  speed?: number | null; // bytes / second
  eta?: number | null; // seconds
  title?: string | null;
  thumbnail?: string | null;
  uploader?: string | null;
  duration?: number | null;
  /** Estimated bytes, when the service says. */
  expectedSize?: number | null;
  /** Set once when the link holds several videos: their 1-based positions. */
  entries?: number[];
};

export type NetworkState = { online: boolean; wifi: boolean };

export type Probe = { title?: string | null; duration?: number | null; size?: number | null; count: number };

export type SavedCopy = {
  /** Where Keep's copy lives now: a library file, or the shared copy if it moved. */
  uri: string;
  galleryUri: string;
  size: number;
};

export type DownloadResult = {
  uri: string;
  size: number;
  title?: string | null;
  thumbnail?: string | null;
  uploader?: string | null;
  duration?: number | null;
};

/** Services with an optional sign-in. */
export type Service = 'youtube' | 'instagram' | 'x' | 'facebook';
/** Everything Keep downloads from. */
export type Source = Service | 'tiktok';

/** How hard the engine pushes. Chosen automatically; see src/lib/gears.ts. */
export type Gear = 'steady' | 'auto' | 'turbo';

type NativeDownloadOptions = {
  kind: string;
  quality: string;
  cookies: string | null;
  cookieDomain: string;
  service: Source;
  gear?: Gear;
  /** False to resume the partial files of an earlier attempt. */
  fresh?: boolean;
  entry?: number | null;
  subtitles?: string | null;
};

const COOKIE_DOMAIN: Record<Source, string> = {
  youtube: '.youtube.com',
  instagram: '.instagram.com',
  x: '.x.com',
  facebook: '.facebook.com',
  tiktok: '.tiktok.com',
};

type NativeEngine = {
  prepare(): Promise<{ version: string | null }>;
  update(): Promise<{ updated: boolean; version: string | null }>;
  download(id: string, url: string, options: NativeDownloadOptions): Promise<DownloadResult>;
  cancel(id: string): boolean;
  probe(url: string, options: NativeDownloadOptions): Promise<Probe>;
  expandPlaylist(url: string, options: NativeDownloadOptions): Promise<{ url: string; title: string | null }[]>;
  saveToGallery(uri: string, options: { kind: string; deleteSource: boolean }): Promise<SavedCopy>;
  deleteMedia(uri: string): Promise<boolean>;
  mediaSizes(uris: string[]): Promise<number[]>;
  shareMedia(uris: string[], mime: string, title: string): Promise<boolean>;
  writeBackup(name: string, json: string): Promise<boolean>;
  takeSharedText(): string | null;
  networkState(): NetworkState;
  notifyFinished(title: string, text: string): void;
  addListener(event: 'onShare', listener: () => void): EventSubscription;
  addListener(event: 'onNetwork', listener: (e: NetworkState) => void): EventSubscription;
  addListener(event: 'onNotificationAction', listener: (e: { action: 'pause' | 'cancel' }) => void): EventSubscription;
  sessionCookies(service: Service): Promise<string | null>;
  signOut(service: Service): Promise<boolean>;
  addListener(event: 'onProgress', listener: (e: ProgressEvent) => void): EventSubscription;
  addListener(event: 'onUpdateProgress', listener: (e: { progress: number }) => void): EventSubscription;
  appVersion(): { versionName: string | null; versionCode: number };
  checkForUpdate(): Promise<Release | null>;
  installUpdate(): Promise<'installing' | 'needs-permission'>;
  canInstallUpdates(): boolean;
  openInstallPermission(): void;
  setUpdateChecks(enabled: boolean): void;
};

/** A newer published version of Keep. */
export type Release = {
  versionCode: number;
  versionName: string;
  tag: string;
  apkUrl: string;
  sha256: string | null;
  size: number;
  notes: string;
  publishedAt: string;
  pageUrl: string;
};

const native = requireOptionalNativeModule<NativeEngine>('KeepEngine');

/** False on platforms without the on-device engine (iOS, web, Expo Go). */
export const engineAvailable = native != null;

function engine(): NativeEngine {
  if (!native) throw new Error('The download engine runs on Android. Install the Keep APK.');
  return native;
}

/** Cookies for services that have a sign-in; TikTok has none in Keep. */
async function session(source: Source) {
  const cookies = source === 'tiktok' ? null : await Engine.sessionCookies(source);
  return { service: source, cookies, cookieDomain: COOKIE_DOMAIN[source] };
}

export const Engine = {
  prepare: () => engine().prepare(),
  update: () => engine().update(),
  /** Downloads one link, using the signed-in session for that service if there is one. */
  download: async (
    id: string,
    url: string,
    opts: {
      kind: string;
      quality: string;
      service: Source;
      gear: Gear;
      fresh: boolean;
      entry?: number | null;
      subtitles?: string | null;
    },
  ) => engine().download(id, url, { ...opts, ...(await session(opts.service)) }),
  /** Title and estimated size, without downloading. */
  probe: async (url: string, opts: { kind: string; quality: string; service: Source }) =>
    engine().probe(url, { ...opts, ...(await session(opts.service)) }),
  /** The videos in a YouTube playlist (the first 200). */
  expandPlaylist: async (url: string) =>
    engine().expandPlaylist(url, { kind: 'video', quality: 'best', ...(await session('youtube')) }),

  /** Copies a finished file to the Gallery (video) or Music (audio); can make that the only copy. */
  saveToGallery: (uri: string, kind: string, deleteSource: boolean) =>
    engine().saveToGallery(uri, { kind, deleteSource }),
  /** False when Android won't let Keep delete the file. */
  deleteMedia: (uri: string) => (native ? native.deleteMedia(uri) : Promise.resolve(true)),
  /** Bytes per file, -1 when missing or unreadable. */
  mediaSizes: (uris: string[]) => engine().mediaSizes(uris),
  shareMedia: (uris: string[], mime: string, title: string) => engine().shareMedia(uris, mime, title),
  writeBackup: (name: string, json: string) => engine().writeBackup(name, json),

  /** Text another app shared to Keep; each share is returned once. */
  takeSharedText: () => native?.takeSharedText() ?? null,
  onShare: (listener: () => void): EventSubscription | null => (native ? native.addListener('onShare', listener) : null),
  networkState: (): NetworkState => native?.networkState() ?? { online: true, wifi: true },
  onNetwork: (listener: (e: NetworkState) => void): EventSubscription | null =>
    native ? native.addListener('onNetwork', listener) : null,
  onNotificationAction: (listener: (e: { action: 'pause' | 'cancel' }) => void): EventSubscription | null =>
    native ? native.addListener('onNotificationAction', listener) : null,
  notifyFinished: (title: string, text: string) => native?.notifyFinished(title, text),
  cancel: (id: string) => (native ? native.cancel(id) : false),
  sessionCookies: (service: Service) =>
    native ? native.sessionCookies(service).catch(() => null) : Promise.resolve(null),
  signOut: (service: Service) => (native ? native.signOut(service) : Promise.resolve(false)),
  onProgress: (listener: (e: ProgressEvent) => void): EventSubscription | null =>
    native ? native.addListener('onProgress', listener) : null,

  // Self-update from GitHub releases.
  appVersion: () => (native ? native.appVersion() : null),
  /** The latest release if it's newer than this install, else null. */
  checkForUpdate: () => (native ? native.checkForUpdate() : Promise.resolve(null)),
  installUpdate: () => engine().installUpdate(),
  canInstallUpdates: () => (native ? native.canInstallUpdates() : false),
  openInstallPermission: () => native?.openInstallPermission(),
  setUpdateChecks: (enabled: boolean) => native?.setUpdateChecks(enabled),
  onUpdateProgress: (listener: (e: { progress: number }) => void): EventSubscription | null =>
    native ? native.addListener('onUpdateProgress', listener) : null,
};
