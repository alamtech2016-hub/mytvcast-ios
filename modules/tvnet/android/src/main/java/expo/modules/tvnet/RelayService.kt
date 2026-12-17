package expo.modules.tvnet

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
import android.os.IBinder
import android.os.PowerManager

/**
 * Keeps the relay alive while casting: without a foreground service Android freezes the app (and the relay the TV
 * is downloading from) shortly after the screen turns off. Holds a partial wake lock (CPU) and a Wi-Fi lock for the
 * duration, and shows the required ongoing notification.
 */
class RelayService : Service() {
  private var wake: PowerManager.WakeLock? = null
  private var wifi: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra("title") ?: "Casting to TV"
    val notification = buildNotification(title)
    if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    else startForeground(NOTIF_ID, notification)
    acquireLocks()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    try { wake?.takeIf { it.isHeld }?.release() } catch (e: Exception) { /* ignore */ }
    try { wifi?.takeIf { it.isHeld }?.release() } catch (e: Exception) { /* ignore */ }
    super.onDestroy()
  }

  private fun acquireLocks() {
    if (wake == null) {
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mytvcast:relay").apply { setReferenceCounted(false); acquire(6 * 60 * 60 * 1000L) }
    }
    if (wifi == null) {
      val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
      @Suppress("DEPRECATION")
      val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
      wifi = wm.createWifiLock(mode, "mytvcast:relay").apply { setReferenceCounted(false); acquire() }
    }
  }

  private fun buildNotification(title: String): Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Casting", NotificationManager.IMPORTANCE_LOW))
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
    return b.setContentTitle(title)
      .setContentText("Streaming to your TV through this phone. Tap to open.")
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setOngoing(true)
      .apply { open?.let { setContentIntent(it) } }
      .build()
  }

  companion object {
    private const val CHANNEL = "mytvcast_casting"
    private const val NOTIF_ID = 4242

    fun start(ctx: Context, title: String) {
      val i = Intent(ctx, RelayService::class.java).putExtra("title", title)
      if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
    }

    fun stop(ctx: Context) {
      ctx.stopService(Intent(ctx, RelayService::class.java))
    }
  }
}
