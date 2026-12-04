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
};

export type DownloadResult = {
  uri: string;
  size: number;
  title?: string | null;
  thumbnail?: string | null;
  uploader?: string | null;
  duration?: number | null;
};

export type Service = 'youtube' | 'instagram' | 'x' | 'facebook';

/** How hard the engine pushes. Chosen automatically; see src/lib/gears.ts. */
export type Gear = 'steady' | 'auto' | 'turbo';

type NativeDownloadOptions = {
  kind: string;
  quality: string;
  cookies: string | null;
  cookieDomain: string;
  service: Service;
  gear: Gear;
  /** False to resume the partial files of an earlier attempt. */
  fresh: boolean;
};

const COOKIE_DOMAIN: Record<Service, string> = {
  youtube: '.youtube.com',
  instagram: '.instagram.com',
  x: '.x.com',
  facebook: '.facebook.com',
};

type NativeEngine = {
  prepare(): Promise<{ version: string | null }>;
  update(): Promise<{ updated: boolean; version: string | null }>;
  download(id: string, url: string, options: NativeDownloadOptions): Promise<DownloadResult>;
  cancel(id: string): boolean;
  /** Resolves with the library file actually saved, which may have been re-encoded. */
  saveToGallery(uri: string): Promise<{ uri: string; size: number }>;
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

export const Engine = {
  prepare: () => engine().prepare(),
  update: () => engine().update(),
  /** Downloads one link, using the signed-in session for that service if there is one. */
  download: async (
    id: string,
    url: string,
    opts: { kind: string; quality: string; service: Service; gear: Gear; fresh: boolean },
  ) => {
    const cookies = await Engine.sessionCookies(opts.service);
    return engine().download(id, url, { ...opts, cookies, cookieDomain: COOKIE_DOMAIN[opts.service] });
  },
  saveToGallery: (uri: string) => engine().saveToGallery(uri),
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
