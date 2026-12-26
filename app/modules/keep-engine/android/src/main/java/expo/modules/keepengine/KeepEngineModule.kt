package expo.modules.keepengine

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.webkit.CookieManager
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

/**
 * On-device download engine.
 *
 * Wraps yt-dlp (with its bundled Python, QuickJS and ffmpeg) so the phone itself
 * fetches the media — no server needed.
 *
 * Downloads run on a small pool so several links can download at once; each
 * yt-dlp job is its own process. How many actually run is decided by the app
 * (Settings → Downloads at once); the pool size is only a hard ceiling.
 * Startup and updates run on their own thread, and an update takes the engine
 * lock exclusively so yt-dlp is never swapped out from under a running download.
 */
class KeepEngineModule : Module() {
  private val control = Executors.newSingleThreadExecutor { r -> Thread(r, "keep-engine-control") }
  private val downloadThreads = AtomicInteger()
  private val downloads = Executors.newFixedThreadPool(MAX_PARALLEL) { r ->
    Thread(r, "keep-engine-download-${downloadThreads.incrementAndGet()}")
  }
  private val gallery = Executors.newSingleThreadExecutor { r -> Thread(r, "keep-engine-gallery") }
  private val updates = Executors.newSingleThreadExecutor { r -> Thread(r, "keep-engine-updates") }
  /** Downloads share the read side; an engine update needs the write side. */
  private val engineLock = ReentrantReadWriteLock()
  /** Guards picking a free file name in the library when jobs finish together. */
  private val libraryLock = Any()
  private val probes = Executors.newFixedThreadPool(2) { r -> Thread(r, "keep-engine-probe") }
  private val cancelled = Collections.synchronizedSet(HashSet<String>())

  @Volatile private var ready = false
  @Volatile private var secretsSwept = false
  /** Text shared to Keep from another app, until the interface collects it. */
  @Volatile private var pendingShare: String? = null
  @Volatile private var lastNetwork: Map<String, Any?>? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  private val context: Context
    get() = requireNotNull(appContext.reactContext?.applicationContext) { "React context is not available" }

  override fun definition() = ModuleDefinition {
    Name("KeepEngine")

    Events("onProgress", "onUpdateProgress", "onShare", "onNetwork", "onNotificationAction")

    OnCreate {
      KeepDownloadService.onAction = { action -> sendEvent("onNotificationAction", mapOf("action" to action)) }
      watchNetwork()
    }

    OnDestroy {
      KeepDownloadService.onAction = null
      networkCallback?.let { cb -> runCatching { connectivity()?.unregisterNetworkCallback(cb) } }
      networkCallback = null
    }

    // ---- share target ------------------------------------------------------ //

    OnNewIntent { intent ->
      consumeShare(intent)?.let {
        pendingShare = it
        sendEvent("onShare", emptyMap<String, Any?>())
      }
    }

    /** Text shared to Keep, handed over once. */
    Function("takeSharedText") {
      val text = pendingShare ?: appContext.currentActivity?.intent?.let { consumeShare(it) }
      pendingShare = null
      text
    }

    // ---- network ------------------------------------------------------------ //

    Function("networkState") { networkState() }

    /** Tells the user the queue is done, for when Keep isn't on screen. */
    Function("notifyFinished") { title: String, text: String ->
      KeepDownloadService.notifyFinished(context, title, text)
    }

    // ---- self-update ------------------------------------------------------ //

    Function("appVersion") {
      val info = KeepUpdater.installed(context)
      mapOf("versionName" to info.versionName, "versionCode" to KeepUpdater.installedVersionCode(context).toDouble())
    }

    AsyncFunction("checkForUpdate") { promise: Promise ->
      control.execute {
        try {
          val release = KeepUpdater.latest()
          val newer = release != null && release.versionCode > KeepUpdater.installedVersionCode(context)
          promise.resolve(if (newer) release!!.toMap() else null)
        } catch (e: Throwable) {
          promise.reject("ERR_UPDATE_CHECK", e.message ?: "Couldn't check for updates", e)
        }
      }
    }

    // Downloads, verifies and opens the installer. Resolves "needs-permission"
    // when Android must first be told Keep may install updates.
    AsyncFunction("installUpdate") { promise: Promise ->
      updates.execute {
        try {
          val ctx = context
          val release = KeepUpdater.latest() ?: throw IllegalStateException("No update is published")
          check(release.versionCode > KeepUpdater.installedVersionCode(ctx)) { "Keep is up to date" }
          val apk = KeepUpdater.download(ctx, release) { p -> sendEvent("onUpdateProgress", mapOf("progress" to p)) }
          if (!KeepUpdater.canInstall(ctx)) {
            promise.resolve("needs-permission")
            return@execute
          }
          KeepUpdater.clearNotification(ctx)
          KeepUpdater.install(ctx, apk)
          promise.resolve("installing")
        } catch (e: Throwable) {
          promise.reject("ERR_UPDATE", e.message ?: "Update failed", e)
        }
      }
    }

    Function("canInstallUpdates") { KeepUpdater.canInstall(context) }

    Function("openInstallPermission") { KeepUpdater.openInstallPermission(context) }

    Function("setUpdateChecks") { enabled: Boolean -> KeepUpdater.schedule(context, enabled) }

    /** Unpacks the runtime on first launch (a few seconds) and reports the yt-dlp version. */
    AsyncFunction("prepare") { promise: Promise ->
      control.execute {
        try {
          ensureReady()
          try { sweepSecrets() } catch (_: Exception) {}
          try { sweepStaleJobs() } catch (_: Exception) {}
          promise.resolve(mapOf("version" to YoutubeDL.version(context)))
        } catch (e: Throwable) {
          promise.reject("ERR_PREPARE", startupError(e), e)
        }
      }
    }

    AsyncFunction("update") { promise: Promise ->
      control.execute {
        try {
          ensureReady()
          // Waits for running downloads to finish; new ones wait for the update.
          val status = engineLock.write { YoutubeDL.updateYoutubeDL(context, YoutubeDL.UpdateChannel.STABLE) }
          promise.resolve(
            mapOf(
              "updated" to (status == YoutubeDL.UpdateStatus.DONE),
              "version" to YoutubeDL.version(context)
            )
          )
        } catch (e: Throwable) {
          promise.reject("ERR_UPDATE", e.message ?: "Update failed", e)
        }
      }
    }

    // Options travel as one map so new settings don't change the call shape:
    // kind, quality, cookies, cookieDomain, service, gear, fresh, entry, subtitles.
    AsyncFunction("download") { id: String, url: String, options: Map<String, Any?>, promise: Promise ->
      val job = jobFrom(id, url, options)
      cancelled.remove(id)
      val ctx = context
      KeepDownloadService.jobStarted(ctx, id)
      downloads.execute {
        var succeeded = false
        try {
          if (cancelled.contains(id)) throw YoutubeDL.CanceledException()
          val result = engineLock.read { runDownload(job) }
          succeeded = true
          promise.resolve(result)
        } catch (e: Throwable) {
          if (cancelled.remove(id) || e is YoutubeDL.CanceledException) {
            promise.reject("ERR_CANCELLED", "Cancelled", e)
          } else {
            promise.reject("ERR_DOWNLOAD", cleanError(e), e)
          }
        } finally {
          KeepDownloadService.jobEnded(id)
          // The session cookies are needed only while yt-dlp runs. Never leave
          // them on disk, whatever way the job ended.
          deleteSecrets(File(ctx.cacheDir, "keep-jobs/$id"))
          // Keep partial files after a failure or a gear change so the next
          // attempt resumes instead of starting over. Stale jobs are swept at startup.
          if (succeeded) File(ctx.cacheDir, "keep-jobs/$id").deleteRecursively()
        }
      }
    }

    /** Looks a link up without downloading it: title, size, length. */
    AsyncFunction("probe") { url: String, options: Map<String, Any?>, promise: Promise ->
      probes.execute {
        val job = jobFrom("probe-${System.nanoTime()}", url, options)
        val dir = File(context.cacheDir, "keep-jobs/${job.id}").apply { mkdirs() }
        try {
          ensureReady()
          val found = engineLock.read { lookUp(job, dir) }
          val info = found.first()
          promise.resolve(
            mapOf(
              "title" to info.optStringOrNull("title"),
              "duration" to info.optDouble("duration").takeUnless { it.isNaN() },
              "size" to found.sumOf { expectedSize(it) }.takeIf { it > 0 }?.toDouble(),
              "count" to found.size
            )
          )
        } catch (e: Throwable) {
          promise.reject("ERR_PROBE", cleanError(e), e)
        } finally {
          dir.deleteRecursively()
        }
      }
    }

    /** The videos in a playlist, without looking each one up. */
    AsyncFunction("expandPlaylist") { url: String, options: Map<String, Any?>, promise: Promise ->
      probes.execute {
        val job = jobFrom("playlist-${System.nanoTime()}", url, options)
        val dir = File(context.cacheDir, "keep-jobs/${job.id}").apply { mkdirs() }
        try {
          ensureReady()
          val cookieFile = job.cookies?.let { writeCookieFile(dir, it, job.cookieDomain) }
          val req = baseRequest(url, job, cookieFile, playlist = true)
          req.addOption("--flat-playlist")
          req.addOption("--dump-json")
          req.addOption("--ignore-errors")
          req.addOption("--playlist-end", MAX_PLAYLIST)
          val out = engineLock.read { YoutubeDL.execute(req, job.id, false, null).out }
          val videos = jsonLines(out).mapNotNull { v ->
            val link = v.optStringOrNull("webpage_url") ?: v.optStringOrNull("url") ?: return@mapNotNull null
            mapOf("url" to link, "title" to v.optStringOrNull("title"))
          }
          promise.resolve(videos)
        } catch (e: Throwable) {
          promise.reject("ERR_PLAYLIST", cleanError(e), e)
        } finally {
          dir.deleteRecursively()
        }
      }
    }

    // ---- finished files ------------------------------------------------------ //

    // Copies a library file into the shared Gallery (video) or Music (audio).
    // With deleteSource the shared copy becomes the only one.
    AsyncFunction("saveToGallery") { uri: String, options: Map<String, Any?>, promise: Promise ->
      gallery.execute {
        try {
          promise.resolve(
            MediaLibrary.save(
              context,
              uri,
              audio = options["kind"] == "audio",
              deleteSource = options["deleteSource"] as? Boolean ?: false
            )
          )
        } catch (e: Throwable) {
          promise.reject("ERR_GALLERY", e.message ?: "Could not save to Gallery", e)
        }
      }
    }

    /** False when Android won't let Keep delete it (a file from an earlier install). */
    AsyncFunction("deleteMedia") { uri: String, promise: Promise ->
      gallery.execute { promise.resolve(MediaLibrary.delete(context, uri)) }
    }

    /** Size of each file in bytes, or -1 when it's gone or can't be read. */
    AsyncFunction("mediaSizes") { uris: List<String>, promise: Promise ->
      gallery.execute { promise.resolve(uris.map { MediaLibrary.size(context, it).toDouble() }) }
    }

    AsyncFunction("shareMedia") { uris: List<String>, mime: String, title: String, promise: Promise ->
      try {
        MediaLibrary.share(appContext.currentActivity ?: context, uris, mime, title)
        promise.resolve(true)
      } catch (e: Throwable) {
        promise.reject("ERR_SHARE", e.message ?: "Could not share", e)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("writeBackup") { name: String, json: String, promise: Promise ->
      gallery.execute {
        try {
          MediaLibrary.writeDownload(context, name, json)
          promise.resolve(true)
        } catch (e: Throwable) {
          promise.reject("ERR_BACKUP", e.message ?: "Could not write the backup", e)
        }
      }
    }

    Function("cancel") { id: String ->
      cancelled.add(id)
      YoutubeDL.destroyProcessById(id)
    }

    // ---- Account sessions (shared with the sign-in WebView) ----------------- //

    /** The cookie header for a service, or null when not signed in. */
    AsyncFunction("sessionCookies") { service: String ->
      val (url, markers) = when (service) {
        "youtube" -> "https://www.youtube.com" to listOf("SAPISID=", "__Secure-3PSID=", "LOGIN_INFO=")
        "x" -> "https://x.com" to listOf("auth_token=")
        "facebook" -> "https://www.facebook.com" to listOf("c_user=")
        else -> "https://www.instagram.com" to listOf("sessionid=")
      }
      val header = CookieManager.getInstance().getCookie(url)
      val cookieNames = header?.split(";")?.mapNotNull { pair ->
        val name = pair.substringBefore("=").trim()
        name.takeIf { pair.contains("=") && pair.substringAfter("=").isNotBlank() }
      }.orEmpty()
      if (markers.any { it.removeSuffix("=") in cookieNames }) header else null
    }.runOnQueue(Queues.MAIN)

    /** Signs out of one service only, by expiring its cookies. */
    AsyncFunction("signOut") { service: String, promise: Promise ->
      val cm = CookieManager.getInstance()
      val targets = when (service) {
        "youtube" -> listOf("https://www.youtube.com" to ".youtube.com", "https://accounts.google.com" to ".google.com")
        "x" -> listOf("https://x.com" to ".x.com", "https://twitter.com" to ".twitter.com")
        "facebook" -> listOf("https://www.facebook.com" to ".facebook.com", "https://m.facebook.com" to ".facebook.com")
        else -> listOf("https://www.instagram.com" to ".instagram.com")
      }
      for ((url, domain) in targets) {
        val names = cm.getCookie(url)?.split(";")?.map { it.substringBefore("=").trim() }?.filter { it.isNotEmpty() }
        names?.forEach { name ->
          val expired = "$name=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure"
          cm.setCookie(url, expired)
          cm.setCookie(url, "$expired; Domain=$domain")
        }
      }
      cm.flush()
      promise.resolve(true)
    }.runOnQueue(Queues.MAIN)
  }

  // ------------------------------------------------------------------------ //

  @Synchronized
  private fun ensureReady() {
    if (ready) return
    try {
      YoutubeDL.init(context)
    } catch (e: Throwable) {
      throw IllegalStateException("Python and yt-dlp initialization failed", e)
    }
    try {
      FFmpeg.init(context)
    } catch (e: Throwable) {
      throw IllegalStateException("FFmpeg initialization failed", e)
    }
    ready = true
  }

  private fun emit(id: String, phase: String, progress: Double, speed: Double? = null, eta: Long? = null) {
    KeepDownloadService.jobProgress(id, progress)
    sendEvent(
      "onProgress",
      mapOf("id" to id, "phase" to phase, "progress" to progress, "speed" to speed, "eta" to eta)
    )
  }

  private data class DownloadJob(
    val id: String,
    val url: String,
    val kind: String,
    val quality: String,
    val cookies: String?,
    val cookieDomain: String,
    val service: String,
    val gear: Gear,
    val fresh: Boolean,
    /** Which video of a multi-video post (1-based), or null for the post itself. */
    val entry: Int?,
    /** yt-dlp language patterns to embed, or null for no subtitles. */
    val subtitles: String?
  )

  private fun jobFrom(id: String, url: String, options: Map<String, Any?>) = DownloadJob(
    id = id,
    url = url,
    kind = options["kind"] as? String ?: "video",
    quality = options["quality"] as? String ?: "best",
    cookies = options["cookies"] as? String,
    cookieDomain = options["cookieDomain"] as? String ?: ".youtube.com",
    service = options["service"] as? String ?: "youtube",
    gear = Gear.from(options["gear"] as? String),
    fresh = options["fresh"] as? Boolean ?: true,
    entry = (options["entry"] as? Number)?.toInt()?.takeIf { it > 0 },
    subtitles = (options["subtitles"] as? String)?.takeIf { it.isNotBlank() }
  )

  /**
   * How hard the engine pushes. Each platform gets its own tuning in [tune].
   * The app shifts automatically: every download starts in Auto, moves up to
   * Turbo if it crawls, and down to Steady if its connection drops. Each shift
   * resumes the partial files rather than starting over.
   */
  enum class Gear {
    /** One connection, patient retries, simple progressive files. For bad networks. */
    STEADY,
    /** Tuned per platform. */
    AUTO,
    /** Many parallel connections. Fastest on good networks; may be throttled. */
    TURBO;

    companion object {
      fun from(value: String?): Gear = when (value) {
        "steady" -> STEADY
        "turbo" -> TURBO
        else -> AUTO
      }
    }
  }

  private fun baseRequest(
    url: String?,
    job: DownloadJob,
    cookieFile: File?,
    playlist: Boolean = false
  ): YoutubeDLRequest {
    val req = if (url == null) YoutubeDLRequest(emptyList<String>()) else YoutubeDLRequest(url)
    req.addOption("--ignore-config")
    req.addOption("--verbose")
    req.addOption("--no-colors")
    // The wrapper otherwise disables caching, refetching EJS scripts every time.
    req.addOption("--cache-dir", File(context.cacheDir, "keep-engine-cache").absolutePath)
    req.addOption(if (playlist) "--yes-playlist" else "--no-playlist")
    req.addOption("--no-mtime")
    req.addOption("--remote-components", "ejs:github")
    if (cookieFile != null) req.addOption("--cookies", cookieFile.absolutePath)
    tune(req, job)
    return req
  }

  /**
   * Per-platform, per-gear tuning.
   *
   * - YouTube throttles single long requests, so Auto and Turbo fetch in chunks.
   * - Instagram and Facebook serve DASH: video and audio as separate files,
   *   fetched in parallel.
   * - X serves HLS: hundreds of tiny fragments, which crawl one at a time. Auto
   *   fetches eight at once; Steady prefers X's single progressive MP4 instead.
   * - Every gear retries with exponential back-off, so a dropped connection
   *   resumes rather than ending the download.
   */
  private fun tune(req: YoutubeDLRequest, job: DownloadJob) {
    val gear = job.gear
    val fragments = when (gear) {
      Gear.STEADY -> 1
      Gear.AUTO -> when (job.service) { "x" -> 8; else -> 4 }
      Gear.TURBO -> when (job.service) { "x" -> 16; else -> 8 }
    }
    req.addOption("--concurrent-fragments", fragments)
    req.addOption("--socket-timeout", if (gear == Gear.STEADY) 60 else 30)
    req.addOption("--retries", if (gear == Gear.STEADY) 25 else 10)
    req.addOption("--fragment-retries", if (gear == Gear.STEADY) 25 else 10)
    req.addOption("--extractor-retries", 3)
    req.addCommands(listOf("--retry-sleep", "http:exp=1:20", "--retry-sleep", "fragment:exp=1:20"))
    if (job.service == "youtube" && gear != Gear.STEADY) {
      req.addOption("--http-chunk-size", if (gear == Gear.TURBO) "20M" else "10M")
    }

    // Steady prefers plain HTTPS files over fragmented streams: fewer requests,
    // fewer chances to fail.
    val proto = if (gear == Gear.STEADY) "proto," else ""
    if (job.kind == "audio") {
      req.addOption("-f", "ba/b")
      req.addOption("-S", "${proto}acodec:m4a")
    } else {
      // H.264 + AAC plays everywhere on Android; resolution is the cap the user picked.
      req.addOption("-f", "bv*+ba/b")
      val res = if (job.quality == "best") "" else ",res:${job.quality}"
      req.addOption("-S", "${proto}vcodec:h264$res,acodec:m4a")
    }
  }

  /**
   * Extracts a link's metadata. A post can hold several videos (Instagram
   * carousels, X posts); each comes back as its own entry. Photos in such a
   * post are skipped rather than failing the videos beside them.
   */
  private fun lookUp(job: DownloadJob, dir: File): List<JSONObject> {
    val cookieFile = job.cookies?.let { writeCookieFile(dir, it, job.cookieDomain) }
    val req = baseRequest(job.url, job, cookieFile)
    req.addOption("--dump-json")
    req.addOption("--ignore-errors")
    job.entry?.let { req.addOption("--playlist-items", it) }
    return jsonLines(YoutubeDL.execute(req, job.id, false, null).out).ifEmpty {
      throw IllegalStateException("The engine returned no video metadata")
    }
  }

  private fun jsonLines(out: String): List<JSONObject> =
    out.lineSequence().filter { it.trimStart().startsWith("{") }.map { JSONObject(it) }.toList()

  /** Bytes the chosen formats will take, or 0 when the service doesn't say. */
  private fun expectedSize(info: JSONObject): Long {
    fun one(f: JSONObject): Long {
      for (key in listOf("filesize", "filesize_approx")) f.optLong(key).takeIf { it > 0 }?.let { return it }
      val tbr = f.optDouble("tbr")
      val duration = info.optDouble("duration")
      return if (tbr.isNaN() || duration.isNaN()) 0 else (tbr * 125 * duration).toLong()
    }
    val formats = info.optJSONArray("requested_formats") ?: return one(info)
    return (0 until formats.length()).sumOf { one(formats.getJSONObject(it)) }
  }

  private fun runDownload(job: DownloadJob): Map<String, Any?> {
    val id = job.id
    emit(id, "preparing", 0.0)
    ensureReady()

    val jobDir = File(context.cacheDir, "keep-jobs/$id").apply {
      // A first attempt starts clean; a retry or gear change keeps the partial
      // files so yt-dlp resumes them.
      if (job.fresh) deleteRecursively()
      mkdirs()
      listFiles()?.filter { it.name == "info.json" || it.name == "output-path.txt" }?.forEach { it.delete() }
    }
    val cookieFile = job.cookies?.let { writeCookieFile(jobDir, it, job.cookieDomain) }

    // 1. Metadata — gives the UI a title and thumbnail straight away, and tells us
    //    how many streams (video + audio) will be fetched so progress is honest.
    val found = lookUp(job, jobDir)
    if (cancelled.contains(id)) throw YoutubeDL.CanceledException()
    val info = found.first()
    // Only the first video belongs to this job. The app queues the others.
    val entries = if (job.entry == null && found.size > 1) {
      found.map { it.optInt("playlist_index") }.filter { it > 0 }
    } else emptyList()
    val parts = info.optJSONArray("requested_formats")?.length()?.coerceAtLeast(1) ?: 1
    val expected = expectedSize(info)
    val meta = mapOf(
      "title" to info.optStringOrNull("title"),
      "thumbnail" to info.optStringOrNull("thumbnail"),
      "uploader" to (info.optStringOrNull("uploader") ?: info.optStringOrNull("channel")),
      "duration" to info.optDouble("duration").takeUnless { it.isNaN() },
      "expectedSize" to expected.takeIf { it > 0 }?.toDouble()
    )
    KeepDownloadService.jobProgress(id, 0.0, meta["title"] as? String)
    sendEvent("onProgress", mapOf("id" to id, "phase" to "downloading", "progress" to 0.0, "entries" to entries) + meta)

    // Merging needs the parts and the finished file side by side.
    val have = jobDir.listFiles()?.sumOf { it.length() } ?: 0L
    val needed = expected * 2 - have + SPARE_BYTES
    if (expected > 0 && jobDir.usableSpace < needed) {
      throw IllegalStateException("There is no space left on the phone for this video")
    }

    // 2. Download.
    // Reuse the extraction, including selected formats and request headers.
    // Extracting again doubles requests and repeats YouTube's JS challenges.
    val infoFile = File(jobDir, "info.json").apply { writeText(info.toString()) }
    val outputFile = File(jobDir, "output-path.txt")
    val req = baseRequest(null, job, cookieFile)
    req.addOption("--load-info-json", infoFile.absolutePath)
    req.addCommands(listOf("--print-to-file", "after_move:filepath", outputFile.absolutePath))
    req.addOption("--restrict-filenames")
    req.addOption("-o", "${jobDir.absolutePath}/%(title).80B [%(id)s].%(ext)s")
    if (job.kind == "audio") {
      req.addOption("-x")
      req.addOption("--audio-format", "m4a")
      req.addOption("--embed-metadata")
    } else {
      req.addOption("--merge-output-format", "mp4")
      req.addOption("--remux-video", "mp4")
      job.subtitles?.let { langs ->
        req.addOption("--write-subs")
        req.addOption("--sub-langs", langs)
        req.addOption("--embed-subs")
        // A subtitle that won't download must not cost the user the video.
        req.addOption("--ignore-errors")
      }
    }

    val speedRe = Regex("""at\s+([\d.]+)\s*([KMG]?i?B)/s""")
    var part = -1
    var lastEmit = 0L
    var lastPhase = ""
    YoutubeDL.execute(req, id, false) { pct, eta, line ->
      val subtitle = SUBTITLE_FILE.containsMatchIn(line)
      if (line.startsWith("[download] Destination:") && !subtitle) part = (part + 1).coerceAtMost(parts - 1)
      val processing = line.startsWith("[Merger]") || line.startsWith("[EmbedSubtitle]") || line.startsWith("[ExtractAudio]") ||
        line.startsWith("[VideoRemuxer]") || line.startsWith("[Fixup") || line.startsWith("[Metadata]")
      val phase = if (processing) "processing" else "downloading"
      val now = System.currentTimeMillis()
      if (phase == lastPhase && now - lastEmit < 300) return@execute
      lastEmit = now
      lastPhase = phase
      if (processing) {
        emit(id, phase, 1.0)
      } else if (pct >= 0) {
        val overall = (part.coerceAtLeast(0) + pct / 100.0) / parts
        val speed = speedRe.find(line)?.let { m -> toBytes(m.groupValues[1], m.groupValues[2]) }
        emit(id, phase, overall.coerceIn(0.0, 1.0), speed, eta.takeIf { it >= 0 })
      }
    }
    if (cancelled.contains(id)) throw YoutubeDL.CanceledException()

    // 3. Move the finished file into the app's library folder.
    // Never select the largest file: a cookie jar or metadata file is not media.
    var produced = outputFile.takeIf { it.isFile }?.readLines()?.lastOrNull { it.isNotBlank() }
      ?.let { File(it).canonicalFile }
      ?: throw IllegalStateException("Download completed without a final media path")
    check(produced.parentFile == jobDir.canonicalFile && produced.isFile && produced.length() > 0) {
      "Download completed without a valid media file"
    }

    // 4. GIF-style clips (and anything this phone can't decode) are re-encoded
    // once so the Gallery can play them too, not only Keep's own player.
    if (job.kind != "audio") {
      emit(id, "processing", 1.0)
      produced = try {
        GalleryCompat.ensure(context, produced) { cancelled.contains(id) }
      } catch (_: InterruptedException) {
        throw YoutubeDL.CanceledException()
      }
    }

    val library = File(context.filesDir, "Keep").apply { mkdirs() }
    // Two jobs can finish at the same moment with the same title; reserve the
    // name atomically so neither overwrites the other.
    val target = synchronized(libraryLock) {
      var candidate = File(library, produced.name)
      var n = 1
      while (!candidate.createNewFile()) {
        candidate = File(library, "${produced.nameWithoutExtension} ($n).${produced.extension}")
        n++
      }
      candidate
    }
    if (!produced.renameTo(target)) {
      produced.copyTo(target, overwrite = true)
      produced.delete()
    }

    return meta + mapOf(
      "uri" to "file://${target.absolutePath}",
      "size" to target.length().toDouble()
    )
  }

  /** Converts a WebView cookie header into the Netscape file yt-dlp reads. */
  private fun writeCookieFile(dir: File, header: String, domain: String): File {
    val expiry = 0 // Preserve session semantics; do not invent a one-year lifetime.
    val host = "www" + domain // e.g. www.youtube.com, for host-only __Host- cookies
    val lines = header.split(";").mapNotNull { pair ->
      val i = pair.indexOf('=')
      if (i <= 0) return@mapNotNull null
      val name = pair.substring(0, i).trim()
      val value = pair.substring(i + 1).trim()
      if (name.startsWith("__Host-")) "$host\tFALSE\t/\tTRUE\t$expiry\t$name\t$value"
      else "$domain\tTRUE\t/\tTRUE\t$expiry\t$name\t$value"
    }
    return File(dir, "cookies.txt").apply {
      writeText("# Netscape HTTP Cookie File\n" + lines.joinToString("\n") + "\n")
    }
  }

  private fun toBytes(value: String, unit: String): Double? {
    val v = value.toDoubleOrNull() ?: return null
    val mult = when (unit.firstOrNull()) {
      'K' -> 1024.0
      'M' -> 1024.0 * 1024
      'G' -> 1024.0 * 1024 * 1024
      else -> 1.0
    }
    return v * mult
  }

  private fun startupError(error: Throwable): String {
    // Startup has no media URL or session cookies. Preserve causes because the
    // wrapper often reports only "failed to initialize" at the outer layer.
    val causes = generateSequence(error) { it.cause }.take(8).joinToString("\nCaused by: ") {
      "${it.javaClass.name}: ${it.message ?: "No message"}"
    }
    val libs = listOf("libpython.zip.so", "libffmpeg.zip.so", "libpython.so", "libffmpeg.so", "libqjs.so")
      .joinToString(", ") { name ->
        val file = File(context.applicationInfo.nativeLibraryDir, name)
        "$name=${if (file.isFile) file.length().toString() else "missing"}"
      }
    return "Android ${android.os.Build.VERSION.RELEASE} (API ${android.os.Build.VERSION.SDK_INT}); " +
      "ABIs ${android.os.Build.SUPPORTED_ABIS.joinToString()}; " +
      "free storage ${context.filesDir.usableSpace / 1048576} MB\n$libs\n$causes\n" +
      android.util.Log.getStackTraceString(error).take(9000)
  }

  private fun cleanError(e: Throwable): String {
    // Keep warnings and traceback context; a lone last line can be meaningless.
    // Do not expose cookies or signed media URLs in copyable diagnostics.
    val raw = generateSequence(e) { it.cause }.take(8).joinToString("\nCaused by: ") {
      "${it.javaClass.simpleName}: ${it.message ?: "No message"}"
    }
    val safe = raw.replace(Regex("\u001B\\[[0-9;]*m"), "")
      .lineSequence().filterNot { line ->
        listOf("cookie:", "authorization:", "set-cookie:").any { line.contains(it, ignoreCase = true) }
      }.joinToString("\n")
      .replace(Regex("https?://[^\\s]+"), "[URL removed]")
      .replace(Regex("(?i)(sessionid|sapisid|__secure-[^=\\s]+|po_token)=([^\\s;]+)"), "$1=[redacted]")
    return "yt-dlp ${runCatching { YoutubeDL.version(context) }.getOrNull() ?: "unknown"}\n" + safe.takeLast(12000)
  }

  private fun deleteSecrets(jobDir: File) {
    for (name in listOf("cookies.txt", "info.json")) File(jobDir, name).delete()
  }

  /** Earlier versions left cookie files behind after a failed download. */
  private fun sweepSecrets() {
    if (secretsSwept) return
    secretsSwept = true
    File(context.cacheDir, "keep-jobs").listFiles()?.forEach { deleteSecrets(it) }
  }

  // ---- share target and network --------------------------------------------- //

  private fun consumeShare(intent: Intent): String? {
    if (intent.action != Intent.ACTION_SEND) return null
    // Reopening Keep from Recents replays the old intent; that isn't a new share.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.takeIf { it.isNotBlank() }
    intent.removeExtra(Intent.EXTRA_TEXT)
    return text
  }

  private fun connectivity() = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

  /** Wi-Fi here means Wi-Fi or a cable: anything but mobile data. */
  private fun describe(caps: NetworkCapabilities?): Map<String, Any?> = mapOf(
    "online" to (caps != null),
    "wifi" to (caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
      (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)))
  )

  private fun networkState(): Map<String, Any?> = try {
    val cm = connectivity()
    describe(cm?.getNetworkCapabilities(cm.activeNetwork))
  } catch (_: Exception) {
    describe(null)
  }

  private fun watchNetwork() {
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = publish(describe(caps))
      override fun onLost(network: Network) = publish(describe(null))
    }
    try {
      connectivity()?.registerDefaultNetworkCallback(callback)
      networkCallback = callback
    } catch (_: Exception) {
      // The app still reads the state once at startup.
    }
  }

  private fun publish(state: Map<String, Any?>) {
    if (state == lastNetwork) return
    lastNetwork = state
    sendEvent("onNetwork", state)
  }

  /** Removes partial downloads nobody came back for. */
  private fun sweepStaleJobs() {
    val cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
    File(context.cacheDir, "keep-jobs").listFiles()?.forEach { dir ->
      if (dir.lastModified() < cutoff) dir.deleteRecursively()
    }
  }

  companion object {
    /** Hard ceiling on simultaneous downloads; matches MAX_CONCURRENCY in the app. */
    private const val MAX_PARALLEL = 5
    /** Longest playlist read in one go. */
    private const val MAX_PLAYLIST = 200
    private val SUBTITLE_FILE = Regex("""\.(vtt|srt|ttml|srv\d|json3|ass)\s*$""")
    private const val SPARE_BYTES = 50L * 1024 * 1024
  }

  private fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotBlank() } else null
}
