import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Engine, engineAvailable, type Service } from '../../modules/keep-engine';
import { Card, Hairline, Row, Segmented, SectionLabel, TextButton, ToggleRow } from '../components/ui';
import { useQueue } from '../lib/store';
import { useUpdates } from '../lib/updates';
import type { Kind, Quality } from '../lib/types';
import { space, type, usePalette } from '../theme';
import { SignInSheet } from './SignInSheet';

const ACCOUNTS: { service: Service; label: string; detail: string; signedInDetail: string }[] = [
  {
    service: 'youtube',
    label: 'YouTube',
    detail: 'Needed when YouTube asks to confirm you’re not a bot. A spare Google account is best.',
    signedInDetail: 'Session saved. YouTube may still reject a download.',
  },
  {
    service: 'instagram',
    label: 'Instagram',
    detail: 'Makes reels and posts download far more reliably.',
    signedInDetail: 'Session saved. Instagram may require verification.',
  },
  {
    service: 'x',
    label: 'X (Twitter)',
    detail: 'Needed for posts from protected or sensitive-media accounts.',
    signedInDetail: 'Session saved. X may still limit downloads.',
  },
  {
    service: 'facebook',
    label: 'Facebook',
    detail: 'Needed for videos shared with friends or in private groups.',
    signedInDetail: 'Session saved. Facebook may ask you to confirm it’s you.',
  },
];

export function SettingsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const c = usePalette();
  const u = useUpdates();
  const updateDetail =
    u.status === 'checking'
      ? 'Checking…'
      : u.status === 'available' && u.release
        ? `${u.release.versionName} is ready`
        : u.status === 'current'
          ? 'Up to date'
          : u.status === 'error'
            ? u.error ?? "Couldn't check for updates"
            : 'Updates come from the Keep releases on GitHub';
  const q = useQueue();
  const s = q.settings;
  const [signedIn, setSignedIn] = useState<Record<Service, boolean>>({ youtube: false, instagram: false, x: false, facebook: false });
  const [sheet, setSheet] = useState<Service | null>(null);

  const refresh = async () => {
    const [yt, ig, x, fb] = await Promise.all([
      Engine.sessionCookies('youtube'),
      Engine.sessionCookies('instagram'),
      Engine.sessionCookies('x'),
      Engine.sessionCookies('facebook'),
    ]);
    setSignedIn({ youtube: !!yt, instagram: !!ig, x: !!x, facebook: !!fb });
  };

  useEffect(() => {
    if (visible) refresh().catch(() => {});
  }, [visible]);

  const e = q.engine;
  const busy = e.status === 'starting' || e.status === 'updating';
  const engineDetail =
    e.status === 'unavailable'
      ? 'Runs on Android only.'
      : e.status === 'starting'
        ? 'Starting…'
        : e.status === 'updating'
          ? 'Checking for updates…'
          : e.status === 'error'
            ? e.message || "Couldn't start."
            : [e.version ? `yt-dlp ${e.version}` : null, e.message].filter(Boolean).join(' · ');

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
        <View style={styles.bar}>
          <Text style={[type.title, { color: c.text }]}>Settings</Text>
          <View style={styles.done}>
            <TextButton label="Done" onPress={onClose} style={{ fontWeight: '600' }} />
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.container}>
          <SectionLabel>Defaults</SectionLabel>
          <Text style={[type.caption, { color: c.secondary, marginBottom: space.s }]}>Format</Text>
          <Segmented<Kind>
            options={[
              { value: 'video', label: 'Video' },
              { value: 'audio', label: 'Audio only' },
            ]}
            value={s.kind}
            onChange={(v) => q.updateSettings({ kind: v })}
          />
          <Text style={[type.caption, { color: c.secondary, marginBottom: space.s, marginTop: space.l }]}>Quality</Text>
          <Segmented<Quality>
            options={[
              { value: 'best', label: 'Best' },
              { value: '1080', label: '1080p' },
              { value: '720', label: '720p' },
              { value: '480', label: '480p' },
              { value: '360', label: '360p' },
            ]}
            value={s.quality}
            onChange={(v) => q.updateSettings({ quality: v })}
          />
          <Text style={[type.caption, { color: c.secondary, marginBottom: space.s, marginTop: space.l }]}>
            Downloads at once
          </Text>
          <Segmented<string>
            options={['1', '2', '3', '4', '5'].map((n) => ({ value: n, label: n }))}
            value={String(s.concurrency)}
            onChange={(v) => q.updateSettings({ concurrency: Number(v) })}
          />
          <Text style={[type.caption, styles.foot, { color: c.secondary }]}>
            More at once finishes a long list sooner, but uses more data and battery, and some services slow you down.
          </Text>

          <SectionLabel>Accounts</SectionLabel>
          <Card>
            {ACCOUNTS.map((a, i) => (
              <View key={a.service}>
                {i > 0 && <Hairline />}
                <Row label={a.label} detail={signedIn[a.service] ? a.signedInDetail : a.detail}>
                  {signedIn[a.service] ? (
                    <TextButton
                      label="Sign out"
                      tone="danger"
                      onPress={async () => {
                        await Engine.signOut(a.service);
                        await refresh();
                        q.tap();
                      }}
                    />
                  ) : (
                    <TextButton label="Sign in" onPress={() => setSheet(a.service)} disabled={!engineAvailable} />
                  )}
                </Row>
              </View>
            ))}
          </Card>
          <Text style={[type.caption, styles.foot, { color: c.secondary }]}>
            Optional. You sign in on the real Google, Instagram, X or Facebook page; Keep never sees your password.
          </Text>

          <SectionLabel>Behaviour</SectionLabel>
          <Card>
            <ToggleRow
              label="Save videos to Gallery"
              detail="Into an album called “Keep”."
              value={s.saveToPhotos}
              onChange={(v) => q.updateSettings({ saveToPhotos: v })}
            />
            <Hairline />
            <ToggleRow
              label="Offer copied links"
              detail="When you open Keep with a link on the clipboard."
              value={s.watchClipboard}
              onChange={(v) => q.updateSettings({ watchClipboard: v })}
            />
            <Hairline />
            <ToggleRow label="Haptics" value={s.haptics} onChange={(v) => q.updateSettings({ haptics: v })} />
          </Card>

          <SectionLabel>Engine</SectionLabel>
          <Card>
            <Row label="Download engine" detail={engineDetail}>
              {busy ? (
                <ActivityIndicator color={c.secondary} />
              ) : e.status === 'ready' ? (
                <TextButton label="Update" onPress={q.updateEngine} />
              ) : e.status === 'error' ? (
                <TextButton label="Retry" onPress={q.retryEngine} />
              ) : null}
            </Row>
            {e.status === 'error' && e.message ? (
              <Row label="Startup error details" detail="Copy these details to get help.">
                <TextButton label="Copy" onPress={() => Clipboard.setStringAsync(e.message ?? '')} />
              </Row>
            ) : null}
          </Card>
          <Text style={[type.caption, styles.foot, { color: c.secondary }]}>
            Everything happens on this phone. Keep updates its engine once a day so YouTube, Instagram, X and Facebook keep working.
          </Text>

          <SectionLabel>App</SectionLabel>
          <Card>
            <Row label={u.installed?.versionName ? `Keep ${u.installed.versionName}` : 'Keep'} detail={updateDetail}>
              {u.status === 'checking' ? (
                <ActivityIndicator color={c.secondary} />
              ) : u.status === 'available' ? (
                <TextButton label="Update" onPress={() => void u.check(true)} />
              ) : (
                <TextButton label="Check" onPress={() => void u.check(true)} />
              )}
            </Row>
            <Hairline />
            <ToggleRow
              label="Tell me about updates"
              detail="A notification when a new version is out, even when Keep is closed."
              value={s.updateNotifications}
              onChange={(v) => q.updateSettings({ updateNotifications: v })}
            />
          </Card>

          <Text style={[type.caption, styles.foot, { color: c.tertiary, textAlign: 'center', marginTop: space.xxl }]}>
            Only download content you own or have permission to save.
          </Text>
        </ScrollView>
      </SafeAreaView>

      <SignInSheet
        service={sheet}
        onClose={(ok) => {
          setSheet(null);
          refresh().catch(() => {});
          if (ok) q.tap('success');
        }}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  bar: { height: 56, alignItems: 'center', justifyContent: 'center' },
  done: { position: 'absolute', right: space.xl, top: 0, bottom: 0, justifyContent: 'center' },
  container: { paddingHorizontal: space.xl, paddingBottom: space.xxxl },
  foot: { marginTop: space.s, lineHeight: 18 },
});
