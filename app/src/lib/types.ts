import type { Platform } from './links';
import type { Gear } from './gears';

export type Kind = 'video' | 'audio';
export type Quality = 'best' | '1080' | '720' | '480' | '360';

export type ItemStatus =
  | 'pending' // waiting its turn
  | 'downloading' // fetching streams from the platform
  | 'processing' // merging / converting on the phone
  | 'done'
  | 'failed'
  | 'cancelled';

export type Item = {
  id: string;
  url: string;
  platform: Platform;
  kind: Kind;
  quality: Quality;
  status: ItemStatus;
  progress: number; // 0..1
  speed?: number | null;
  preparing?: boolean;
  title?: string | null;
  thumbnail?: string | null;
  uploader?: string | null;
  duration?: number | null;
  error?: string | null;
  errorDetail?: string | null; // raw engine message, for "Copy details"
  localUri?: string | null;
  size?: number | null;
  /** Estimated bytes, known once the link has been looked up. */
  expectedSize?: number | null;
  /** Which video of a multi-video post this is (1-based). */
  entry?: number | null;
  /** A copy is in the phone's Gallery (video) or Music (audio). */
  savedToPhotos?: boolean;
  /** The gear the engine chose for this item (Auto unless it shifted). */
  gear?: Gear | null;
  /** Shifted up to Turbo because it was crawling. */
  upshifted?: boolean;
  /** Shifted down to Steady after a connection dropped. */
  downshifted?: boolean;
  /** Set once an attempt has begun; later attempts resume its partial files. */
  started?: boolean;
  addedAt: number;
  finishedAt?: number;
};

export type Settings = {
  kind: Kind;
  quality: Quality;
  saveToPhotos: boolean;
  /** Save audio to the phone's Music folder. */
  saveToMusic: boolean;
  /** Once a file is in the Gallery or Music, don't keep a second copy inside Keep. */
  singleCopy: boolean;
  /** Download only on Wi-Fi (or a cable), never mobile data. */
  wifiOnly: boolean;
  /** Embed the subtitles a video comes with. */
  subtitles: boolean;
  /** Notify when the queue finishes while Keep is off screen. */
  finishedAlerts: boolean;
  /** Links shared from another app start straight away. */
  shareStarts: boolean;
  haptics: boolean;
  watchClipboard: boolean;
  lastEngineUpdate: number;
  /** Downloads that may run at the same time (1–5). */
  concurrency: number;
  /** Check for new versions of Keep in the background and notify. */
  updateNotifications: boolean;
  /** Version the user chose "Later" for; not offered again on open. */
  skippedUpdate: number;
};

export type EngineState = {
  status: 'starting' | 'ready' | 'updating' | 'unavailable' | 'error';
  version: string | null;
  message?: string;
};

export const ACTIVE: ItemStatus[] = ['downloading', 'processing'];
