import { PermissionsAndroid, Platform } from 'react-native';

let asked = false;

/**
 * Android 13+ hides the "Downloading…" notification unless the app may post
 * notifications. Downloads keep running either way; this only makes progress
 * visible. Asks at most once per launch, and never again after "Don't ask".
 */
export async function ensureDownloadNotifications(): Promise<void> {
  if (asked || Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  asked = true;
  try {
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (await PermissionsAndroid.check(perm)) return;
    await PermissionsAndroid.request(perm, {
      title: 'Show download progress?',
      message: 'Keep keeps downloading when you leave the app, and shows its progress in a notification.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not now',
    });
  } catch {
    // Older React Native or no activity: nothing to do.
  }
}
