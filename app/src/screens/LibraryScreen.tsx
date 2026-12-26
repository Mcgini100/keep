import { Ionicons } from '@expo/vector-icons';
import { VideoView, useVideoPlayer } from 'expo-video';
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, BackHandler, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Engine } from '../../modules/keep-engine';
import { ItemRow } from '../components/ItemRow';
import { Empty, Hairline, IconButton, ScreenTitle, Segmented, TextButton } from '../components/ui';
import { formatBytes } from '../lib/format';
import { arrange, type Sort } from '../lib/queue';
import { canShareStorage, useQueue } from '../lib/store';
import type { Item } from '../lib/types';
import { DOCK_CLEARANCE, radius, space, type, usePalette } from '../theme';

type Filter = 'all' | 'video' | 'audio';

const NEXT_SORT: Record<Sort, Sort> = { newest: 'name', name: 'largest', largest: 'newest' };
const SORT_LABEL: Record<Sort, string> = { newest: 'Newest', name: 'Name', largest: 'Largest' };

export function LibraryScreen() {
  const c = usePalette();
  const q = useQueue();
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('newest');
  const [query, setQuery] = useState('');
  const [playing, setPlaying] = useState<Item | null>(null);
  const [saving, setSaving] = useState(false);
  // Null when not selecting; long press starts it.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);

  const items = useMemo(() => arrange(q.library, { kind: filter, query, sort }), [q.library, filter, query, sort]);
  const total = q.library.reduce((n, i) => n + (i.size ?? 0), 0);
  const picked = selected ? q.library.filter((i) => selected.has(i.id)) : [];

  // Android's back button leaves selection first, not the app.
  const selecting = selected !== null;
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelected(null);
      return true;
    });
    return () => sub.remove();
  }, [selecting]);

  const toggle = (id: string) => {
    const next = new Set(selected ?? []);
    if (!next.delete(id)) next.add(id);
    setSelected(next.size ? next : null);
  };

  /** Splits off files that were deleted or moved outside Keep, and offers to tidy them away. */
  const present = async (wanted: Item[]): Promise<Item[]> => {
    const sizes = await Engine.mediaSizes(wanted.map((i) => i.localUri ?? '')).catch(() => wanted.map(() => 1));
    const gone = wanted.filter((_, i) => sizes[i] < 0);
    if (gone.length) {
      Alert.alert(
        gone.length === 1 ? 'File not found' : `${gone.length} files not found`,
        'Keep can’t open this. It may have been deleted in your Gallery or another app.',
        [
          { text: 'Leave it', style: 'cancel' },
          { text: 'Remove from library', onPress: () => q.forget(gone.map((i) => i.id)) },
        ],
      );
    }
    return wanted.filter((_, i) => sizes[i] >= 0);
  };

  const open = async (item: Item) => {
    q.tap();
    const [ok] = await present([item]);
    if (ok) setPlaying(ok);
  };

  const share = async (wanted: Item[]) => {
    const ok = await present(wanted);
    if (!ok.length) return;
    const kinds = new Set(ok.map((i) => i.kind));
    const mime = kinds.size > 1 ? '*/*' : ok[0].kind === 'audio' ? 'audio/mp4' : 'video/mp4';
    try {
      await Engine.shareMedia(ok.map((i) => i.localUri!), mime, ok.length === 1 ? ok[0].title ?? 'Share' : `Share ${ok.length} files`);
      setSelected(null);
    } catch (error) {
      Alert.alert('Unable to share', (error as Error).message || 'Please try again.');
    }
  };

  const save = async (wanted: Item[]) => {
    if (saving) return;
    setSaving(true);
    let failed = 0;
    let reason = '';
    for (const item of wanted) {
      try {
        await q.saveItemToGallery(item);
      } catch (error) {
        failed += 1;
        reason = (error as Error).message;
      }
    }
    setSaving(false);
    setSelected(null);
    if (failed) Alert.alert(failed === 1 ? 'Could not save a file' : `Could not save ${failed} files`, reason || 'Please try again.');
    else Alert.alert('Saved', 'Look for “Keep” in your Gallery or Music.');
  };

  const confirmDelete = (wanted: Item[]) => {
    const ids = wanted.map((i) => i.id);
    const shared = wanted.filter((i) => i.savedToPhotos);
    const onlyCopyIsShared = wanted.some((i) => i.localUri?.startsWith('content://'));
    const doDelete = async () => {
      setSelected(null);
      const refused = await q.remove(ids);
      if (refused) {
        Alert.alert(
          'Removed from Keep',
          `Android didn’t let Keep delete ${refused === 1 ? 'a file' : `${refused} files`} saved by an earlier install. You can delete ${refused === 1 ? 'it' : 'them'} in your Gallery or Files app.`,
        );
      }
    };
    Alert.alert(
      wanted.length === 1 ? 'Delete this file?' : `Delete ${wanted.length} files?`,
      onlyCopyIsShared
        ? 'This deletes from your phone, including the Gallery and Music.'
        : shared.length === wanted.length
          ? 'The copies in your Gallery or Music stay.'
          : 'This removes the files stored inside Keep. Any that aren’t in your Gallery or Music will be gone.',
      [
        { text: 'Cancel', style: 'cancel' },
        // Only safe to offer when every file has a copy outside Keep.
        ...(onlyCopyIsShared && shared.length === wanted.length
          ? [{ text: 'Only remove from Keep', onPress: () => { q.forget(ids); setSelected(null); } }]
          : []),
        { text: 'Delete', style: 'destructive' as const, onPress: () => void doDelete() },
      ],
    );
  };

  const canSave = (it: Item) => !it.savedToPhotos && (it.kind === 'video' || canShareStorage);

  const header = (
    <>
      <ScreenTitle
        kicker="No. 03 — Library"
        title="Library"
        count={q.library.length}
        right={
          q.library.length > 1 ? (
            <TextButton label={SORT_LABEL[sort]} tone="secondary" onPress={() => { setSort(NEXT_SORT[sort]); q.tap(); }} />
          ) : undefined
        }
      />
      <Text style={[type.callout, { color: c.secondary, marginBottom: space.xl }]}>
        {q.library.length === 0
          ? 'Finished downloads live here.'
          : `${q.library.length} ${q.library.length === 1 ? 'file' : 'files'}${total ? ` · ${formatBytes(total)}` : ''}`}
      </Text>
      {q.library.length > 0 && (
        <View style={{ marginBottom: space.l, gap: space.m }}>
          <View style={[styles.search, { backgroundColor: c.surfaceRaised, borderColor: c.hairline }]}>
            <Ionicons name="search" size={16} color={c.tertiary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search titles and creators"
              placeholderTextColor={c.tertiary}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search library"
              style={[type.callout, styles.searchInput, { color: c.text }]}
            />
            {query ? <IconButton name="close" size={18} label="Clear search" onPress={() => setQuery('')} /> : null}
          </View>
          <Segmented
            options={[
              { value: 'all', label: 'All' },
              { value: 'video', label: 'Video' },
              { value: 'audio', label: 'Audio' },
            ]}
            value={filter}
            onChange={setFilter}
          />
        </View>
      )}
      {items.length > 0 && <View style={{ height: 1.5, backgroundColor: c.rule }} />}
    </>
  );

  return (
    <>
      {selected && (
        <View style={[styles.selection, { backgroundColor: c.surfaceRaised, borderBottomColor: c.hairline }]}>
          <IconButton name="close" label="Stop selecting" onPress={() => setSelected(null)} tone="text" />
          <Text style={[type.headline, { color: c.text, flex: 1 }]}>{picked.length} selected</Text>
          {picked.some(canSave) && (
            <IconButton name="download-outline" label="Save to Gallery or Music" onPress={() => void save(picked.filter(canSave))} />
          )}
          <IconButton name="share-outline" label="Share" onPress={() => void share(picked)} tone="accent" />
          <IconButton name="trash-outline" label="Delete" onPress={() => confirmDelete(picked)} tone="danger" />
        </View>
      )}
      <FlatList
        data={items}
        keyExtractor={(it) => it.id}
        extraData={selected}
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        ItemSeparatorComponent={Hairline}
        ListEmptyComponent={
          q.library.length === 0 ? (
            <Empty icon="albums-outline" title="Nothing kept yet" body="Play your downloads here, or find them in your Gallery and Music." />
          ) : (
            <Empty icon="search-outline" title="No matches" body="Try another search or filter." />
          )
        }
        ListFooterComponent={
          items.length > 0 ? (
            <Text style={[type.caption, { color: c.tertiary, textAlign: 'center', marginTop: space.l }]}>
              Tap to play · Long press to select
            </Text>
          ) : undefined
        }
        renderItem={({ item: it }) => {
          const on = !!selected?.has(it.id);
          return (
            <Pressable
              onPress={() => (selected ? toggle(it.id) : void open(it))}
              onLongPress={() => { toggle(it.id); q.tap(); }}
              accessibilityState={selected ? { selected: on } : undefined}
              accessibilityHint={selected ? 'Selects this file' : 'Plays this file. Long press to select.'}
            >
              {({ pressed }) => (
                <View style={[styles.row, { opacity: pressed ? 0.6 : 1 }]}>
                  {selected && (
                    <Ionicons
                      name={on ? 'checkmark-circle' : 'ellipse-outline'}
                      size={22}
                      color={on ? c.accent : c.tertiary}
                      style={{ marginRight: space.m }}
                    />
                  )}
                  <View style={{ flex: 1 }}>
                    <ItemRow
                      item={it}
                      actions={
                        selected
                          ? []
                          : [
                              ...(canSave(it)
                                ? [{ icon: 'download-outline' as const, label: it.kind === 'video' ? 'Save to Gallery' : 'Save to Music', onPress: () => void save([it]) }]
                                : []),
                              { icon: 'share-outline' as const, label: 'Share', onPress: () => void share([it]), tone: 'accent' as const },
                            ]
                      }
                    />
                  </View>
                </View>
              )}
            </Pressable>
          );
        }}
      />
      <Modal visible={!!playing} animationType="slide" onRequestClose={() => setPlaying(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
          <View style={styles.playerHeader}>
            <Text numberOfLines={1} style={[type.headline, { color: c.text, flex: 1 }]}>{playing?.title || 'Playback'}</Text>
            <TextButton label="Done" onPress={() => setPlaying(null)} />
          </View>
          {playing?.localUri && <Player uri={playing.localUri} />}
        </SafeAreaView>
      </Modal>
    </>
  );
}

function Player({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (instance) => instance.play());
  useEffect(() => {
    const subscription = player.addListener('statusChange', ({ status, error }) => {
      if (status === 'error') Alert.alert('Unable to play', error?.message || 'This file could not be played.');
    });
    return () => subscription.remove();
  }, [player]);
  return <VideoView player={player} nativeControls contentFit="contain" style={{ flex: 1, backgroundColor: '#000' }} />;
}

const styles = StyleSheet.create({
  playerHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l, paddingVertical: space.m, gap: space.m },
  container: { paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: DOCK_CLEARANCE },
  row: { flexDirection: 'row', alignItems: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.s, height: 44, borderRadius: radius.m, borderWidth: 1, paddingHorizontal: space.m },
  searchInput: { flex: 1, padding: 0 },
  selection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xl,
    paddingHorizontal: space.xl,
    height: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
