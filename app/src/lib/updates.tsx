import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { Engine, engineAvailable, type Release } from '../../modules/keep-engine';
import { useQueue } from './store';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available' // a newer release exists
  | 'downloading'
  | 'permission' // Android needs "Install unknown apps" allowed for Keep
  | 'installing' // Android's installer is open
  | 'current' // checked by hand, nothing newer
  | 'error';

type Ctx = {
  status: UpdateStatus;
  release: Release | null;
  progress: number;
  error: string | null;
  /** True when the update prompt should be on screen. */
  prompting: boolean;
  installed: { versionName: string | null; versionCode: number } | null;
  check: (manual?: boolean) => Promise<void>;
  update: () => Promise<void>;
  allowInstalls: () => void;
  later: () => void;
};

const UpdateContext = createContext<Ctx | null>(null);

/** Don't hit GitHub on every app switch; once an hour is plenty. */
const RECHECK_MS = 60 * 60 * 1000;

export function UpdateProvider({ children }: { children: React.ReactNode }) {
  const q = useQueue();
  const [status, setStatus] = useState<UpdateStatus>('idle');
  const [release, setRelease] = useState<Release | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [prompting, setPrompting] = useState(false);
  const lastCheck = useRef(0);
  const statusRef = useRef(status);
  statusRef.current = status;
  const skipped = q.settings.skippedUpdate;
  const skippedRef = useRef(skipped);
  skippedRef.current = skipped;

  const installed = useMemo(() => Engine.appVersion(), []);

  const check = useCallback(async (manual = false) => {
    if (!engineAvailable) return;
    if (['checking', 'downloading', 'installing'].includes(statusRef.current)) return;
    if (!manual && Date.now() - lastCheck.current < RECHECK_MS) return;
    lastCheck.current = Date.now();
    setStatus('checking');
    setError(null);
    try {
      const r = await Engine.checkForUpdate();
      setRelease(r);
      setStatus(r ? 'available' : manual ? 'current' : 'idle');
      // Offer it on open, unless the user said "Later" to this very version.
      if (r && (manual || r.versionCode > skippedRef.current)) setPrompting(true);
    } catch (e) {
      setStatus(manual ? 'error' : 'idle');
      if (manual) setError((e as Error).message || "Couldn't check for updates.");
    }
  }, []);

  const update = useCallback(async () => {
    setStatus('downloading');
    setProgress(0);
    setError(null);
    const sub = Engine.onUpdateProgress((e) => setProgress(e.progress));
    try {
      const result = await Engine.installUpdate();
      setStatus(result === 'needs-permission' ? 'permission' : 'installing');
    } catch (e) {
      setStatus('error');
      setError((e as Error).message || 'Update failed. Try again.');
    } finally {
      sub?.remove();
    }
  }, []);

  const allowInstalls = useCallback(() => Engine.openInstallPermission(), []);

  const later = useCallback(() => {
    setPrompting(false);
    if (release) q.updateSettings({ skippedUpdate: release.versionCode });
    if (statusRef.current !== 'downloading') setStatus(release ? 'available' : 'idle');
  }, [release, q]);

  // Background checks (a notification when a new version is out) follow the setting.
  useEffect(() => {
    if (q.hydrated) Engine.setUpdateChecks(q.settings.updateNotifications);
  }, [q.hydrated, q.settings.updateNotifications]);

  // Check on open, and whenever Keep comes back to the front.
  useEffect(() => {
    if (!q.hydrated) return;
    void check();
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      // Back from Android's "Install unknown apps" screen: carry straight on.
      if (statusRef.current === 'permission' && Engine.canInstallUpdates()) {
        void update();
        return;
      }
      // Back from the installer without installing: offer it again.
      if (statusRef.current === 'installing') setStatus('available');
      void check();
    });
    return () => sub.remove();
  }, [q.hydrated, check, update]);

  const value = useMemo<Ctx>(
    () => ({ status, release, progress, error, prompting, installed, check, update, allowInstalls, later }),
    [status, release, progress, error, prompting, installed, check, update, allowInstalls, later],
  );
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdates(): Ctx {
  const ctx = useContext(UpdateContext);
  if (!ctx) throw new Error('useUpdates must be used inside UpdateProvider');
  return ctx;
}
