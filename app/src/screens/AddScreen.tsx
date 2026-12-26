import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton, PlatformMark, PrimaryButton, ScreenTitle, Segmented, SectionLabel, TextButton } from '../components/ui';
import { Engine } from '../../modules/keep-engine';
import { formatBytes } from '../lib/format';
import { extractLinks, prettyUrl } from '../lib/links';
import { appendClipboard, newlineAfterLinkInsertion } from '../lib/paste';
import { ensureDownloadNotifications } from '../lib/notifications';
import { useQueue } from '../lib/store';
import { useKeyboardVisible } from '../lib/useKeyboard';
import type { Kind, Quality } from '../lib/types';
import { DOCK_CLEARANCE, DOCK_HEIGHT, dockOffset, fonts, radius, space, type, usePalette } from '../theme';

/** Height of the floating Download bar, so the list can scroll clear of it. */
export const ACTION_BAR_HEIGHT = 60 + space.m + space.s;

const QUALITIES: { value: Quality; label: string }[] = [
  { value: 'best', label: 'Best' },
  { value: '1080', label: '1080p' },
  { value: '720', label: '720p' },
  { value: '480', label: '480p' },
  { value: '360', label: '360p' },
];

/** Longest list of links drawn under the box. */
const SHOWN = 20;
/** Looking sizes up takes a few seconds a link, so only offer it for a handful. */
const MAX_SIZE_CHECKS = 10;

export function AddScreen({
  onOpenSettings,
  onQueued,
  text,
  setText,
}: {
  onOpenSettings: () => void;
  onQueued: () => void;
  text: string;
  setText: (t: string) => void;
}) {
  const c = usePalette();
  const q = useQueue();
  // Null until the user picks something here, so the saved defaults show as
  // soon as they load, and changing them in Settings is reflected at once.
  const [kindPick, setKind] = useState<Kind | null>(null);
  const [qualityPick, setQuality] = useState<Quality | null>(null);
  const kind = kindPick ?? q.settings.kind;
  const quality = qualityPick ?? q.settings.quality;
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);
  const [expanding, setExpanding] = useState<string | null>(null);
  const titles = useRef(new Map<string, string>());
  const textRef = useRef(text);
  textRef.current = text;
  const formatRef = useRef('');
  formatRef.current = `${kind}|${quality}`;
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const selection = useRef({ start: 0, end: 0 });

  const links = useMemo(() => extractLinks(text), [text]);
  const valid = links.filter((l) => l.platform);
  useEffect(() => setSizes({}), [kind, quality]);

  const checkSizes = async () => {
    const format = formatRef.current;
    setChecking(true);
    const waiting = valid.filter((l) => !sizes[l.url]);
    const worker = async () => {
      for (let l = waiting.shift(); l; l = waiting.shift()) {
        const { url, platform } = l;
        const label = await Engine.probe(url, { kind, quality, service: platform! })
          .then((p) => {
            if (p.title) titles.current.set(url, p.title);
            const size = p.size ? `~${formatBytes(p.size)}` : 'Size unknown';
            return p.count > 1 ? `${p.count} videos · ${size}` : size;
          })
          .catch(() => 'Couldn’t check');
        // The format changed while checking: these sizes no longer apply.
        if (formatRef.current === format) setSizes((s) => ({ ...s, [url]: label }));
      }
    };
    await Promise.all([worker(), worker()]);
    setChecking(false);
  };

  const expand = async (url: string) => {
    setExpanding(url);
    setNotice(null);
    try {
      const videos = await Engine.expandPlaylist(url);
      if (!videos.length) return setNotice('That playlist is empty or private.');
      for (const v of videos) if (v.title) titles.current.set(v.url, v.title);
      // Swap the playlist's own link for its videos, so any can be removed before downloading.
      const rest = extractLinks(textRef.current).filter((l) => l.url !== url).map((l) => l.url);
      setText([...rest, ...videos.map((v) => v.url)].join('\n'));
      if (videos.length >= 200) setNotice('Added the first 200 videos of that playlist.');
    } catch {
      setNotice('Couldn’t read that playlist. If it’s private, sign in under Settings → YouTube.');
    } finally {
      setExpanding(null);
    }
  };

  const engineNote =
    q.engine.status === 'unavailable'
      ? 'Downloads run in the Android app. Install the Keep APK.'
      : q.engine.status === 'error'
        ? `The download engine couldn't start. ${q.engine.message ?? ''}`.trim()
        : q.engine.status === 'starting'
          ? 'Setting up the download engine — first launch takes a moment.'
          : null;

  const paste = async () => {
    const clip = await Clipboard.getStringAsync();
    if (!clip) return setNotice('Clipboard is empty.');
    const next = appendClipboard(text, clip);
    setText(next);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setNativeProps({ selection: { start: next.length, end: next.length } });
    });
    setNotice(null);
    q.tap();
  };

  const add = () => {
    Keyboard.dismiss();
    const added = q.enqueue(
      valid.map((l) => ({ ...l, title: titles.current.get(l.url) ?? null })),
      kind,
      quality,
    );
    if (added === 0) {
      setNotice('Those links are already in your queue.');
      return;
    }
    q.tap('success');
    void ensureDownloadNotifications();
    setText('');
    setNotice(null);
    onQueued();
  };

  const ctaLabel =
    valid.length === 0 ? 'Add to queue' : valid.length === 1 ? 'Download' : `Download ${valid.length}`;
  const atOnce = q.settings.concurrency;
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardVisible();
  const message = notice ?? engineNote;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={[styles.container, { paddingBottom: DOCK_CLEARANCE + ACTION_BAR_HEIGHT + space.xl }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        <ScreenTitle
          kicker="No. 01 — Add"
          title="Keep"
          right={<IconButton name="settings-outline" label="Settings" onPress={onOpenSettings} tone="text" />}
        />
        <Text style={[styles.tagline, { color: c.text }]}>
          Save what you love,{' '}
          <Text style={{ fontFamily: fonts.displayItalic, color: c.accent }}>on your phone.</Text>
        </Text>
        <Text style={[type.callout, { color: c.secondary, marginTop: space.m }]}>
          Paste one link or a whole list.{' '}
          {atOnce === 1 ? 'They download one after another.' : `Up to ${atOnce} download at once.`}
        </Text>
        <Text style={[type.micro, { color: c.tertiary, marginTop: space.m, marginBottom: space.xl }]}>
          YOUTUBE · INSTAGRAM · X · FACEBOOK · TIKTOK
        </Text>

        <View style={[styles.input, { backgroundColor: c.surfaceRaised, borderColor: c.hairline }]}>
          <TextInput
            ref={inputRef}
            value={text}
            onSelectionChange={({ nativeEvent }) => { selection.current = nativeEvent.selection; }}
            onChangeText={(t) => {
              const { start, end } = selection.current;
              const insertion = newlineAfterLinkInsertion(text, t, start, end, (value) => extractLinks(value).some((link) => !!link.platform));
              setText(insertion?.text ?? t);
              if (insertion) requestAnimationFrame(() =>
                inputRef.current?.setNativeProps({ selection: { start: insertion.cursor, end: insertion.cursor } }),
              );
              setNotice(null);
            }}
            placeholder={'youtube.com/watch?v=…\ninstagram.com/reel/…\nx.com/user/status/…\nfacebook.com/reel/…'}
            placeholderTextColor={c.tertiary}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={[type.body, styles.textInput, { color: c.text }]}
            accessibilityLabel="Links to download"
          />
          <View style={styles.inputBar}>
            <TextButton label="Paste" onPress={paste} />
            {text ? <TextButton label="Clear" tone="secondary" onPress={() => setText('')} /> : null}
            {/* While the keyboard hides the floating button, offer it right here. */}
            {keyboard && valid.length > 0 ? (
              <View style={{ marginLeft: 'auto' }}>
                <TextButton label={`${ctaLabel} →`} onPress={add} />
              </View>
            ) : null}
          </View>
        </View>

        {links.length > 0 && (
          <View style={{ marginTop: space.l }}>
            {links.slice(0, SHOWN).map((l) => (
              <View key={l.url} style={styles.link}>
                <PlatformMark platform={l.platform} />
                <Text
                  numberOfLines={1}
                  style={[type.caption, { color: l.platform ? c.text : c.tertiary, flex: 1, marginLeft: space.s }]}
                >
                  {titles.current.get(l.url) ?? prettyUrl(l.url)}
                </Text>
                {l.playlist ? (
                  <TextButton
                    label={expanding === l.url ? 'Reading…' : 'Add its videos'}
                    onPress={() => void expand(l.url)}
                    disabled={!!expanding || q.engine.status !== 'ready'}
                  />
                ) : !l.platform ? (
                  <Text style={[type.caption, { color: c.tertiary }]}>Not supported</Text>
                ) : sizes[l.url] ? (
                  <Text style={[type.mono, { color: c.secondary, marginLeft: space.s }]}>{sizes[l.url]}</Text>
                ) : null}
              </View>
            ))}
            {links.length > SHOWN && (
              <Text style={[type.caption, { color: c.secondary, paddingVertical: 6 }]}>and {links.length - SHOWN} more</Text>
            )}
            {valid.length > 0 && valid.length <= MAX_SIZE_CHECKS && valid.some((l) => !sizes[l.url]) && (
              <View style={{ marginTop: space.s, alignItems: 'flex-start' }}>
                <TextButton
                  label={checking ? 'Checking size…' : 'Check size'}
                  tone="secondary"
                  onPress={() => void checkSizes()}
                  disabled={checking || q.engine.status !== 'ready'}
                />
              </View>
            )}
          </View>
        )}

        <SectionLabel>Format</SectionLabel>
        <Segmented
          options={[
            { value: 'video', label: 'Video' },
            { value: 'audio', label: 'Audio only' },
          ]}
          value={kind}
          onChange={(v) => {
            setKind(v);
            q.tap();
          }}
        />

        {kind === 'video' && (
          <>
            <SectionLabel>Quality</SectionLabel>
            <Segmented
              options={QUALITIES}
              value={quality}
              onChange={(v) => {
                setQuality(v);
                q.tap();
              }}
            />
          </>
        )}

        {message ? <Text style={[type.caption, styles.note, { color: c.secondary }]}>{message}</Text> : null}
      </ScrollView>

      {/* Floats above the dock so it's reachable however long the list is. */}
      {!keyboard && (
        <View
          pointerEvents="box-none"
          style={[
            styles.actionBar,
            { backgroundColor: c.bg, borderTopColor: c.hairline, paddingBottom: dockOffset(insets.bottom) + DOCK_HEIGHT + space.s },
          ]}
        >
          <PrimaryButton label={ctaLabel} onPress={add} disabled={valid.length === 0} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: DOCK_CLEARANCE },
  tagline: { fontFamily: fonts.display, fontSize: 30, lineHeight: 34, letterSpacing: -0.6 },
  input: { borderRadius: radius.l, borderWidth: 1, padding: space.l, paddingBottom: space.m },
  textInput: { minHeight: 120, maxHeight: 240, textAlignVertical: 'top', padding: 0 },
  inputBar: { flexDirection: 'row', gap: space.xl, marginTop: space.m },
  link: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  note: { textAlign: 'center', marginTop: space.xl },
  // Runs to the bottom edge, so scrolled content never shows between it and the dock.
  actionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.xl,
    paddingTop: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
