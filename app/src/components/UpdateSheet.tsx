import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatBytes } from '../lib/format';
import { whatsNew } from '../lib/notes';
import { useUpdates } from '../lib/updates';
import { fonts, radius, space, type, usePalette } from '../theme';
import { PrimaryButton, ProgressBar, TextButton } from './ui';

/** Offers a new version of Keep: download, verify, then Android's installer. */
export function UpdateSheet() {
  const c = usePalette();
  const insets = useSafeAreaInsets();
  const u = useUpdates();
  const r = u.release;
  if (!r) return null;

  const news = whatsNew(r.notes);
  const busy = u.status === 'downloading';
  const body =
    u.status === 'permission'
      ? 'One last step: Android needs your OK for Keep to install its own updates. Turn on “Allow from this source”, then come back.'
      : u.status === 'installing'
        ? 'Tap Update on the screen Android shows. Your library and settings stay as they are.'
        : u.status === 'error'
          ? u.error ?? 'Update failed. Try again.'
          : 'A newer Keep is ready. It installs over this one, and your library and settings stay as they are.';

  return (
    <Modal visible={u.prompting} transparent animationType="fade" onRequestClose={u.later} statusBarTranslucent>
      <Pressable style={styles.scrim} onPress={busy ? undefined : u.later} accessibilityLabel="Close" />
      <View
        style={[
          styles.sheet,
          { backgroundColor: c.bg, borderTopColor: c.rule, paddingBottom: Math.max(insets.bottom, space.l) + space.l },
        ]}
        accessibilityViewIsModal
      >
        <Text style={[type.micro, { color: c.secondary }]}>UPDATE</Text>
        <Text style={[type.title, { color: c.text, marginTop: space.s }]}>
          Keep <Text style={{ fontFamily: fonts.displayItalic, color: c.accent }}>{r.versionName}</Text>
        </Text>
        <Text style={[type.mono, { color: c.secondary, marginTop: space.xs }]}>
          {[u.installed?.versionName ? `from ${u.installed.versionName}` : null, r.size ? formatBytes(r.size) : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <Text style={[type.callout, { color: u.status === 'error' ? c.danger : c.secondary, marginTop: space.m }]}>
          {body}
        </Text>

        {news.length > 0 && u.status === 'available' && (
          <View style={{ marginTop: space.l, gap: space.xs }}>
            {news.map((line) => (
              <Text key={line} numberOfLines={2} style={[type.callout, { color: c.text }]}>
                · {line}
              </Text>
            ))}
          </View>
        )}

        {busy && (
          <View style={{ marginTop: space.l }}>
            <ProgressBar value={u.progress} />
            <Text style={[type.mono, { color: c.text, marginTop: space.s }]}>
              Downloading · {Math.round(u.progress * 100)}%
            </Text>
          </View>
        )}

        <View style={{ marginTop: space.xl }}>
          {u.status === 'permission' ? (
            <PrimaryButton label="Allow updates" onPress={u.allowInstalls} />
          ) : (
            <PrimaryButton
              label={u.status === 'error' ? 'Try again' : u.status === 'installing' ? 'Open installer again' : 'Update'}
              onPress={u.update}
              loading={busy}
            />
          )}
          {!busy && (
            <View style={styles.later}>
              <TextButton label="Later" tone="secondary" onPress={u.later} />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    paddingHorizontal: space.xl,
    paddingTop: space.xl,
    borderTopWidth: 1.5,
    borderTopLeftRadius: radius.l,
    borderTopRightRadius: radius.l,
  },
  later: { alignItems: 'center', marginTop: space.l },
});
