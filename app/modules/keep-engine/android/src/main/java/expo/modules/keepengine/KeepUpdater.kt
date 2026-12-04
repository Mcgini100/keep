package expo.modules.keepengine

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** Its own provider class, so it never clashes with another library's FileProvider. */
class KeepUpdateFileProvider : FileProvider()

/**
 * Self-updates from the GitHub releases this app is published to.
 *
 * Keep is installed from an APK, not a store, so nothing updates it for us.
 * This checks the latest release, downloads keep.apk, verifies it (checksum
 * from GitHub, same package, newer version) and hands it to Android's
 * installer. Android always asks the user to confirm; that can't be skipped
 * for an app the user installed from a browser.
 */
object KeepUpdater {
  const val REPO = "Mcgini100/keep"
  private const val API = "https://api.github.com/repos/$REPO/releases/latest"
  private const val ASSET = "keep.apk"
  private const val CHANNEL_ID = "keep-updates"
  private const val NOTIFICATION_ID = 4108
  private const val WORK_NAME = "keep-update-check"
  private const val PREFS = "keep-updater"

  data class Release(
    val versionCode: Long,
    val versionName: String,
    val tag: String,
    val apkUrl: String,
    val sha256: String?,
    val size: Long,
    val notes: String,
    val publishedAt: String,
    val pageUrl: String
  ) {
    fun toMap(): Map<String, Any?> = mapOf(
      "versionCode" to versionCode.toDouble(),
      "versionName" to versionName,
      "tag" to tag,
      "apkUrl" to apkUrl,
      "sha256" to sha256,
      "size" to size.toDouble(),
      "notes" to notes,
      "publishedAt" to publishedAt,
      "pageUrl" to pageUrl
    )
  }

  fun installed(context: Context): PackageInfo =
    context.packageManager.getPackageInfo(context.packageName, 0)

  @Suppress("DEPRECATION")
  fun installedVersionCode(context: Context): Long {
    val info = installed(context)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()
  }

  /** Reads the latest published release. Network call: never on the main thread. */
  fun latest(): Release? {
    val conn = (URL(API).openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 15_000
      setRequestProperty("Accept", "application/vnd.github+json")
      setRequestProperty("User-Agent", "Keep-Android")
    }
    try {
      if (conn.responseCode != 200) return null
      val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
      val tag = json.optString("tag_name")
      // Releases are tagged v1.0.<build>, and <build> is the APK's versionCode.
      val code = Regex("""(\d+)$""").find(tag)?.groupValues?.get(1)?.toLongOrNull() ?: return null
      val assets = json.optJSONArray("assets") ?: return null
      for (i in 0 until assets.length()) {
        val a = assets.getJSONObject(i)
        if (a.optString("name") != ASSET) continue
        val digest = a.optString("digest").takeIf { it.startsWith("sha256:") }?.removePrefix("sha256:")
        return Release(
          versionCode = code,
          versionName = tag.removePrefix("v"),
          tag = tag,
          apkUrl = a.getString("browser_download_url"),
          sha256 = digest,
          size = a.optLong("size"),
          notes = json.optString("body"),
          publishedAt = json.optString("published_at"),
          pageUrl = json.optString("html_url")
        )
      }
      return null
    } finally {
      conn.disconnect()
    }
  }

  private fun updatesDir(context: Context) = File(context.cacheDir, "updates").apply { mkdirs() }

  /**
   * Downloads and verifies the release APK. Reuses an earlier complete
   * download of the same version. Returns the verified file.
   */
  fun download(context: Context, release: Release, onProgress: (Double) -> Unit): File {
    require(release.apkUrl.startsWith("https://github.com/$REPO/releases/download/")) { "Unexpected update source" }
    val dir = updatesDir(context)
    // Drop any other version left over from before.
    dir.listFiles()?.filter { it.name != "keep-${release.versionCode}.apk" }?.forEach { it.delete() }
    val target = File(dir, "keep-${release.versionCode}.apk")
    if (target.isFile && runCatching { verify(context, target, release) }.isSuccess) {
      onProgress(1.0)
      return target
    }

    val part = File(dir, "keep-${release.versionCode}.apk.part").apply { delete() }
    val conn = (URL(release.apkUrl).openConnection() as HttpURLConnection).apply {
      connectTimeout = 20_000
      readTimeout = 30_000
      instanceFollowRedirects = true
      setRequestProperty("User-Agent", "Keep-Android")
    }
    try {
      check(conn.responseCode == 200) { "Update download failed (HTTP ${conn.responseCode})" }
      val total = conn.contentLengthLong.takeIf { it > 0 } ?: release.size
      var done = 0L
      var lastEmit = 0L
      conn.inputStream.use { input ->
        part.outputStream().use { out ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            done += n
            val now = System.currentTimeMillis()
            if (total > 0 && now - lastEmit > 250) {
              lastEmit = now
              onProgress((done.toDouble() / total).coerceIn(0.0, 0.99))
            }
          }
        }
      }
    } finally {
      conn.disconnect()
    }
    try {
      verify(context, part, release)
    } catch (e: Exception) {
      part.delete()
      throw e
    }
    check(part.renameTo(target)) { "Could not store the update" }
    onProgress(1.0)
    return target
  }

  /** Checksum from GitHub, same package name, and strictly newer than what's installed. */
  @Suppress("DEPRECATION")
  private fun verify(context: Context, apk: File, release: Release) {
    release.sha256?.let { expected ->
      val actual = MessageDigest.getInstance("SHA-256").let { md ->
        apk.inputStream().use { input ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
          }
        }
        md.digest().joinToString("") { "%02x".format(it) }
      }
      check(actual.equals(expected, ignoreCase = true)) { "The update didn't match its checksum. Try again." }
    }
    val info = context.packageManager.getPackageArchiveInfo(apk.absolutePath, 0)
      ?: throw IllegalStateException("The update file is damaged. Try again.")
    check(info.packageName == context.packageName) { "The update is for a different app." }
    val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()
    check(code > installedVersionCode(context)) { "This version is already installed." }
  }

  /** Android 8+ asks once per app before it may install other APKs. */
  fun canInstall(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

  fun openInstallPermission(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    context.startActivity(
      Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
  }

  /** Opens Android's installer on a downloaded, verified APK. */
  fun install(context: Context, apk: File) {
    require(apk.canonicalFile.parentFile == updatesDir(context).canonicalFile && apk.isFile) { "Update file is missing" }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.keepengine.updates", apk)
    val intent = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
  }

  // ---- background checks ----------------------------------------------- //

  /** Checks twice a day on any network, and notifies once per new version. */
  fun schedule(context: Context, enabled: Boolean) {
    val wm = WorkManager.getInstance(context.applicationContext)
    if (!enabled) {
      wm.cancelUniqueWork(WORK_NAME)
      return
    }
    val request = PeriodicWorkRequestBuilder<UpdateCheckWorker>(12, TimeUnit.HOURS)
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      .setInitialDelay(1, TimeUnit.HOURS)
      .build()
    wm.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
  }

  internal fun notifyIfNew(context: Context, release: Release) {
    if (release.versionCode <= installedVersionCode(context)) return
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (prefs.getLong("notified", 0L) >= release.versionCode) return
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return

    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL_ID) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "App updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
          description = "Tells you when a new version of Keep is ready"
        }
      )
    }
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 1, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val notification = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.stat_sys_download_done)
      .setContentTitle("Keep ${release.versionName} is ready")
      .setContentText("Open Keep to update. Your library stays as it is.")
      .setAutoCancel(true)
      .setContentIntent(launch)
      .build()
    try {
      manager.notify(NOTIFICATION_ID, notification)
      prefs.edit().putLong("notified", release.versionCode).apply()
    } catch (_: SecurityException) {
    }
  }

  fun clearNotification(context: Context) {
    (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIFICATION_ID)
  }
}

class UpdateCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result = try {
    KeepUpdater.latest()?.let { KeepUpdater.notifyIfNew(applicationContext, it) }
    Result.success()
  } catch (_: Exception) {
    Result.retry()
  }
}
