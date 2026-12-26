# Keep

A quiet, focused Android app for saving YouTube, Instagram, X (Twitter), Facebook and TikTok videos. Paste one link or a whole list, and Keep downloads several at once, entirely on your phone. No server, no account, no computer needed.

## ⬇️ Download

**[Download Keep for Android (keep.apk)](https://github.com/Mcgini100/keep/releases/latest/download/keep.apk)**

1. Tap the link above on your phone.
2. Open the downloaded `keep.apk`.
3. If Android asks, allow your browser to **install unknown apps**, then tap **Install**.

New versions install straight over the old one, and your library is kept. Once Keep is installed it updates itself: it checks for a new version whenever you open it, and twice a day in the background it sends a notification when one is out. Tap **Update**, then confirm on Android's install screen (Android always asks for apps installed outside a store). The first time, Android also asks you to allow Keep to install updates. All builds are listed on the [Releases page](https://github.com/Mcgini100/keep/releases).

> Works on 64-bit (arm64) Android phones running Android 7.0 or newer, which covers almost every phone made since 2017. The first launch takes a few seconds while the download engine unpacks.

---

## Design

Keep is styled like a well-made archive: things worth keeping deserve a little ceremony.

- **Paper and ink.** A warm paper background and near-black ink in light mode, reversed in dark mode, so it feels printed rather than lit.
- **One signal colour.** A single orange marks only what you can act on or what is moving: the main button, the current tab, live progress.
- **Three voices of type.** A serif display face (Instrument Serif) for titles, the system face for anything you read, and a monospaced face (JetBrains Mono) for the machinery: labels, counts, percentages and speeds.
- **Rules, not boxes.** Lists open with a heavy ink rule and are divided by hairlines, the way an index page is set.
- **Numbered sections.** Each screen carries a small kicker (*No. 02 — Queue*) and a superscript count.
- **A floating dock.** Navigation sits in an ink pill above the content; the current tab expands in orange with its name.
- **Honest motion.** Buttons give when pressed, progress eases forward, and a small orange dot breathes while a download is working.

The icon is a bowl holding a ball: something kept. The source is `design/keep-icon.svg`.

## Features

- **Share to Keep.** In YouTube, Instagram or any other app, tap Share and pick Keep. The download starts with your default format and quality, or waits on the Add screen if you prefer.
- **Paste many links at once.** Put them one per line, separate them with commas, or leave them inside a message. Duplicates and unsupported links are filtered out before you start.
- **Concurrent queue.** Up to five downloads run side by side (three by default), started in the order you added them. Choose how many under **Settings → Downloads at once**; set it to 1 for the old one-at-a-time behaviour.
- **Keeps going in the background.** Leave Keep and downloads carry on, with their progress in a notification. The notification has Pause and Cancel buttons, and another tells you when everything is done. Keep holds the phone awake and Wi-Fi on only while something is downloading.
- **Only on Wi-Fi.** Optional. Downloads wait instead of using mobile data, and stop if the phone leaves Wi-Fi.
- **Playlists and multi-video posts.** Add the videos of a YouTube playlist (up to 200) and remove the ones you don't want. A post with several videos saves all of them.
- **Size before you download.** Tap **Check size** under your links. Keep also stops early if the phone is too full.
- **Subtitles.** Optional. Adds the English subtitles, and those in your phone's language, that a video comes with.
- **Automatic gears.** Every download starts in a gear tuned for its service: YouTube in chunks to dodge throttling, Instagram's and Facebook's separate video and audio in parallel, X's hundreds of small fragments eight at a time. If a download crawls, Keep shifts up to Turbo; if its connection drops, it shifts down to Steady. Either way it picks up from where it stopped instead of starting over.
- **Queue control.** Pause and resume everything, cancel any running item, move any item to the top, or remove items.
- **Retry.** Retry one failed download, or all of them at once.
- **Formats.** Video (MP4, H.264 for universal playback) or audio only (M4A), at Best, 1080p, 720p, 480p or 360p.
- **Live progress.** Shows speed and percentage, then the merge step.
- **Gallery and Music.** Videos are saved to a **Keep** album in your Gallery, and audio to a **Keep** folder in Music. On Android 10 and newer that is the only copy, so nothing is stored twice and your files outlive the app. You can turn each of these off.
- **Library.** Everything you've kept, with search, sorting and filters. Tap to play, long press to select several to share, save or delete.
- **Back up and restore.** Before reinstalling, **Settings → Storage → Back up library** puts every file in the Gallery and Music and saves the list to Downloads (Android 10 and newer).
- **Clipboard.** Open Keep with a link copied and it offers to add it.
- **YouTube, Instagram, X and Facebook sign-in (optional).** YouTube now often asks to *confirm you're not a bot*, and Instagram blocks most signed-out downloads. X needs a session for protected accounts and posts marked sensitive, and Facebook for videos shared with friends or in private groups. Sign in once under **Settings → Accounts**, on the real Google, Instagram, X or Facebook page inside the app, and downloads use your session. Keep stores only the session, never your password, and removes its working copy of it when each download ends. A spare Google account is safest.
- **Error details.** Tap a failed download to see exactly what went wrong, and copy it to share.
- **Self-updating engine.** yt-dlp updates itself once a day, or whenever you tap **Update** in Settings, so downloads keep working when YouTube, Instagram, X or Facebook change.
- **Survives restarts.** The queue, library and settings are saved. Interrupted downloads start again automatically.

Supported links: YouTube videos, Shorts, Music and live replays; Instagram posts, reels and IGTV; and X / Twitter posts with video or GIFs (`x.com` or `twitter.com`, including `/video/2` for a post's second video); and Facebook videos, reels, Watch, live replays and video posts (`facebook.com`, `m.facebook.com`, `fb.watch` and `facebook.com/share/v/…` share links); and TikTok videos (`tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`), but not photo posts.

## How it works

Keep runs [yt-dlp](https://github.com/yt-dlp/yt-dlp) on the phone itself through [youtubedl-android](https://github.com/yausername/youtubedl-android). That library bundles Python, ffmpeg and the QuickJS JavaScript runtime that YouTube now requires. A small native module (`app/modules/keep-engine`) connects it to the React Native interface.

```
paste links ─► queue ─► engine pool (N × yt-dlp + ffmpeg, on-device) ─► Keep library ─► Gallery album
```

## Building

You never need to build it yourself. Every push to `main` makes GitHub Actions build a fresh APK and publish it as the latest release, so the download link above always points to the newest build.

To build locally (needs Node 22, JDK 17 and the Android SDK):

```bash
cd app
npm install
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
# → app/android/app/build/outputs/apk/release/app-release.apk
```

### Signing

Release builds use Expo's public template key until a private one is added. See [docs/SIGNING.md](docs/SIGNING.md).

## Project layout

```
app/
  App.tsx                    tab shell, clipboard offer
  modules/keep-engine/       native Android module wrapping yt-dlp + ffmpeg
  src/theme.ts               colours, spacing, type scale
  src/lib/links.ts           link extraction and platform detection
  src/lib/store.tsx          queue state and concurrent worker pool
  src/lib/scheduler.ts       picks which pending items start next
  src/lib/queue.ts           multi-video posts, library search and sort
  src/lib/backup.ts          library backup format
  src/screens/               Add, Queue, Library, Settings, service sign-in
  src/components/            shared UI pieces
.github/workflows/android.yml  builds and publishes the APK
```

## Responsible use

Only download content you own, content that's openly licensed, or content you have permission to save. Respect creators and each platform's terms.

## License

GPL-3.0 © Musawenkosi Mpofu. Keep is built on youtubedl-android and yt-dlp, and is released under the same copyleft licence.
