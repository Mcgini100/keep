package expo.modules.keepengine

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToInt

/**
 * Keeps Keep alive while it downloads.
 *
 * Android freezes or kills an app soon after it leaves the screen. A foreground
 * service with a visible notification is the supported way to say "this work is
 * for the user, keep going". It also holds a partial wake lock and a Wi-Fi lock
 * so the CPU and radio don't sleep mid-transfer.
 *
 * The service runs only while at least one download is active, plus a short
 * grace period so the app can start the next queued item without the
 * notification flickering away and back.
 */
class KeepDownloadService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    ensureChannel(this)
    acquireLocks()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, build(this), type)
    } catch (e: Exception) {
      // Not allowed right now (e.g. started from the background on Android 12+).
      // Downloads still run; they just aren't protected from the system.
      stopSelf()
    }
    if (jobs.isEmpty()) scheduleStop()
    return START_NOT_STICKY
  }

  // Android 15 caps data-sync services at six hours a day. Stop cleanly rather
  // than let the system crash the app; downloads in flight carry on unprotected.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    releaseLocks()
    if (instance === this) instance = null
    super.onDestroy()
  }

  @SuppressLint("WakelockTimeout")
  private fun acquireLocks() {
    val power = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Keep:downloads").apply {
      setReferenceCounted(false)
      acquire(6 * 60 * 60 * 1000L)
    }
    val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    @Suppress("DEPRECATION")
    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
    wifiLock = wifi?.createWifiLock(mode, "Keep:downloads")?.apply {
      setReferenceCounted(false)
      try { acquire() } catch (_: Exception) {}
    }
  }

  private fun releaseLocks() {
    try { wakeLock?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
    try { wifiLock?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
    wakeLock = null
    wifiLock = null
  }

  private class Job(@Volatile var title: String?, @Volatile var progress: Double)

  companion object {
    private const val CHANNEL_ID = "keep-downloads"
    private const val NOTIFICATION_ID = 4107
    private const val GRACE_MS = 8_000L
    private const val REFRESH_MS = 1_000L

    private val jobs = ConcurrentHashMap<String, Job>()
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var instance: KeepDownloadService? = null
    @Volatile private var appContext: Context? = null
    @Volatile private var lastRefresh = 0L

    private val stopRunnable = Runnable {
      if (jobs.isEmpty()) appContext?.let { it.stopService(Intent(it, KeepDownloadService::class.java)) }
    }

    private fun scheduleStop() {
      main.removeCallbacks(stopRunnable)
      main.postDelayed(stopRunnable, GRACE_MS)
    }

    fun jobStarted(context: Context, id: String) {
      val app = context.applicationContext
      appContext = app
      jobs[id] = Job(null, 0.0)
      main.removeCallbacks(stopRunnable)
      if (instance == null) {
        try {
          ContextCompat.startForegroundService(app, Intent(app, KeepDownloadService::class.java))
        } catch (_: Exception) {
          // Background start refused; nothing else to do.
        }
      } else {
        refresh(force = true)
      }
    }

    fun jobProgress(id: String, progress: Double, title: String? = null) {
      val job = jobs[id] ?: return
      job.progress = progress
      if (title != null) job.title = title
      refresh(force = false)
    }

    fun jobEnded(id: String) {
      jobs.remove(id)
      refresh(force = true)
      if (jobs.isEmpty()) scheduleStop()
    }

    private fun refresh(force: Boolean) {
      val service = instance ?: return
      val now = System.currentTimeMillis()
      if (!force && now - lastRefresh < REFRESH_MS) return
      lastRefresh = now
      try {
        (service.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
          .notify(NOTIFICATION_ID, build(service))
      } catch (_: Exception) {
        // Notifications denied: the service still keeps downloads running.
      }
    }

    private fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Downloads", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Shows progress while Keep downloads in the background"
          setShowBadge(false)
        }
      )
    }

    private fun build(context: Context): Notification {
      val snapshot = jobs.values.toList()
      val count = snapshot.size
      val title = when {
        count == 0 -> "Finishing up"
        count == 1 -> snapshot[0].title ?: "Downloading"
        else -> "Downloading $count at once"
      }
      val avg = if (count == 0) 1.0 else snapshot.sumOf { it.progress } / count
      val pct = (avg * 100).roundToInt().coerceIn(0, 100)
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
      return NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle(title)
        .setContentText(if (count == 0) "Saving to your library" else "$pct% · keeps going when you leave Keep")
        .setProgress(100, pct, count > 0 && pct == 0)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setContentIntent(launch)
        .build()
    }
  }
}
