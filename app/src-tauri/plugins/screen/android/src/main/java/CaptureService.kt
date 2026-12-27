package dev.disnans.screen

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import kotlin.math.abs
import dev.disnans.notifier.DiagLog
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 撮り方の設定。品質と縮小の倍率だけは、撮りながら変えられる */
class CaptureConfig(
  val maxEdge: Int,
  val fps: Int,
  val format: String,
  val diffThreshold: Double,
  val keepaliveMs: Long,
  @Volatile var quality: Double,
  @Volatile var scale: Double = 1.0,
  /** JS が付けた画面の番号（イベントと停止をこの番号で絞る）。0 は無し */
  val captureId: Long = 0,
  val relayBinding: RelayBinding? = null,
  /** 動画の目標の速さ（bps） */
  val bitrate: Int = defaultBitrate(maxEdge),
) {
  // 送信先も一回の取得に固定する。古い取得の完了を、新しい送信先へ流さない。
  @Volatile var relaySink: ((CapturedFrame) -> Unit)? = null
  var previewSink: ((CapturedFrame) -> Unit)? = null
  var endedSink: ((Long, String) -> Unit)? = null
  @Volatile var videoSink: ((EncodedVideo) -> Unit)? = null
  @Volatile var videoFailedSink: ((String) -> Unit)? = null
  /** 中継が求める動画の方式（null は画像で送る） */
  @Volatile var videoCodec: String? = null

  /** 自分のプレビューを表示している（JS が伝える） */
  @Volatile var previewShown = true
  /** アプリの画面が前面か小窓（ScreenPlugin が伝える） */
  @Volatile var previewVisible = true
  /** 中継の先に見ている人がいる（中継が伝える） */
  @Volatile var relayWanted = true

  /** 自分のプレビューに画像が要る。中継でないときは、受け取り先がプレビューだけなのでいつも */
  val previewNeeded: Boolean get() = relaySink == null || (previewShown && previewVisible)
  /** 画面を画像にする必要がある */
  val needsFrames: Boolean get() = (previewSink != null && previewNeeded) || (relaySink != null && relayWanted)

  fun deliver(frame: CapturedFrame) {
    if (frame.captureId != captureId) return
    // 動画で送っている間の画像は、自分のプレビューだけ
    if (relayWanted && videoCodec == null) relaySink?.invoke(frame)
    if (!previewNeeded) return
    try { previewSink?.invoke(frame) } catch (_: Exception) {
      // プレビューの失敗で、ネイティブ送信を止めない。
    }
  }

  companion object {
    fun from(a: StartCaptureArgs, binding: RelayBinding? = null) = CaptureConfig(
      maxEdge = a.maxEdge.coerceIn(160, 4096),
      fps = a.fps.coerceIn(1, 30),
      format = a.format,
      diffThreshold = a.diffThreshold,
      keepaliveMs = a.keepaliveMs.coerceAtLeast(500),
      quality = a.quality.coerceIn(0.1, 1.0),
      captureId = a.captureId,
      relayBinding = binding,
      bitrate = if (a.bitrate > 0) a.bitrate.coerceIn(100_000, 8_000_000) else defaultBitrate(a.maxEdge),
    )

    /** JS の QUALITY_PRESETS の bitrate（JS から届かないとき） */
    fun defaultBitrate(maxEdge: Int): Int = when {
      maxEdge <= 854 -> 800_000
      maxEdge <= 1280 -> 1_500_000
      else -> 3_000_000
    }
  }
}

class CapturedFrame(val data: String, val mime: String, val width: Int, val height: Int, val captureId: Long = 0)

/**
 * 画面のキャプチャ（MediaProjection）を行うフォアグラウンドサービス（foregroundServiceType=mediaProjection）。
 * VirtualDisplay を縮小したサイズで作り、変化があったフレーム（と、変わらなくても一定時間ごとに 1 枚）を
 * JPEG / WebP / PNG にして base64 で frameSink に渡す。
 * Android 14 以降は、startForeground したあとでないと getMediaProjection を呼べない。
 */
class CaptureService : Service() {
  companion object {
    private const val CHANNEL = "screen_capture"
    private const val ONGOING_ID = 7301
    private const val ACTION_STOP = "dev.disnans.screen.STOP_CAPTURE"
    private const val REQUEST_ID = "capture_request_id"
    /** 変化の判定の標本の数。細かい変化（文字の入力など）も拾えるよう、格子を細かめにしている */
    private const val DIFF_W = 64
    private const val DIFF_H = 36
    /** 標本の 1 点でもこれより変わったら（0〜255、RGB の平均）、全体の平均が小さくても「変わった」とする */
    private const val PEAK_THRESHOLD = 24

    @Volatile var running = false
    /** いま撮っている画面の番号（0 は無し）。古い画面の停止はこの番号で無視する */
    @Volatile var currentCaptureId = 0L
    /** 画面の見た目（JS の表示）への送信先 */
    var frameSink: ((CapturedFrame) -> Unit)? = null
    var endSink: ((Long, String) -> Unit)? = null

    private class StartRequest(val code: Int, val data: Intent, val config: CaptureConfig)
    private val starts = CaptureStarts<StartRequest>()
    @Volatile private var activeConfig: CaptureConfig? = null
    @Volatile private var activeService: CaptureService? = null

    /** 画面取得の持ち主（許可待ち・予約・取得中）。停止・更新の指示が今のものかを決める */
    val owner = CaptureOwner()

    /** 開始を頼む。予約は、頼む前に置く（頼んでからサービスが始まるまでの停止を取りこぼさないため） */
    fun start(context: Context, resultCode: Int, data: Intent, config: CaptureConfig) {
      config.previewSink = frameSink
      config.endedSink = endSink
      starts.reserve(config.captureId, StartRequest(resultCode, data, config))
      try {
        ContextCompat.startForegroundService(context, Intent(context, CaptureService::class.java).putExtra(REQUEST_ID, config.captureId))
      } catch (e: Exception) {
        cancelReservation(config.captureId)
        throw e
      }
    }

    /** 予約を取り消す（番号が一致するときだけ）。後から開始が届いても、撮らない */
    fun cancelReservation(captureId: Long): Boolean = starts.cancel(captureId)

    fun stop(context: Context) {
      context.stopService(Intent(context, CaptureService::class.java))
    }

    fun update(quality: Double?, scale: Double?) {
      val c = activeConfig ?: return
      if (quality != null) c.quality = quality.coerceIn(0.1, 1.0)
      if (scale != null) c.scale = scale.coerceIn(0.2, 1.0)
    }

    /** 中継が「大きすぎる」と言ったとき、画質を一段下げる（下限は中継の仕様） */
    fun lowerQualityForRelay(c: CaptureConfig) {
      val t = RelayPacing.lowerQuality(c.quality, c.scale) ?: return
      c.quality = t.first
      c.scale = t.second
      // 静止した画面も、下げた画質で作り直す
      refresh(c, RelayLimits.OVERSIZE_GAP_MS)
    }

    /** いまの画面を 1 枚作り直す（見始めた人・表示し始めたプレビューのため） */
    fun refresh(c: CaptureConfig, delayMs: Long = 0) {
      val s = activeService ?: return
      s.handler?.postDelayed({ if (s.config === c) s.process(force = true) }, delayMs)
    }

    /** 動画を作る側に伝える（取得のスレッドで）。まだ取得が始まっていなければ、始まったときに設定を読む */
    private fun video(c: CaptureConfig, action: (ScreenVideoPump) -> Unit) {
      val s = activeService ?: return
      s.handler?.post { if (s.config === c) s.pump?.let(action) }
    }

    /** 中継からの動画の指示を、この取得に伝えるインターフェース（中継の実行のスレッドから呼ばれる） */
    fun videoControl(c: CaptureConfig): VideoCapture = object : VideoCapture {
      override fun videoMode(codec: String?) {
        c.videoCodec = codec
        video(c) { it.sync() }
        // 画像に戻ったら、いまの画面を 1 枚送る
        if (codec == null) refresh(c)
      }

      override fun videoKey() = video(c) { it.key() }
      override fun videoDone(sent: Boolean) = video(c) { it.done(sent) }
      override fun videoTooLarge(chars: Int) = video(c) { it.tooLarge(chars) }
      override fun videoIdle() = video(c) { it.sync() }
    }
  }

  private var projection: MediaProjection? = null
  private var display: VirtualDisplay? = null
  private var reader: ImageReader? = null
  private var thread: HandlerThread? = null
  @Volatile private var handler: Handler? = null
  @Volatile private var config: CaptureConfig? = null

  // 以下はすべてキャプチャのスレッド（handler）で触る
  private var width = 0
  private var height = 0
  private var latest: Bitmap? = null
  /** 画像にしない間の最新の 1 枚。画素を写さずに持ち、必要になったら写す */
  private var held: Image? = null
  /** 中継するときだけ。取得のスレッドで使う */
  @Volatile private var pump: ScreenVideoPump? = null
  private var prevSample: IntArray? = null
  private var lastSentAt = 0L
  private var lastProcessAt = 0L
  private var processScheduled = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      config?.endedSink?.invoke(currentCaptureId, "stopped")
      stopSelf()
      return START_NOT_STICKY
    }
    // 予約と一致する開始だけを撮る。予約のない・取り消された開始（古い指示）は、この開始だけを終える（今の画面取得は止めない）
    val requestId = intent?.getLongExtra(REQUEST_ID, Long.MIN_VALUE) ?: Long.MIN_VALUE
    val request = starts.take(requestId)
    if (request == null || !owner.accepts(requestId)) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    val cfg = request.config
    try {
      createChannel()
      val n = notification()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(ONGOING_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
      } else {
        startForeground(ONGOING_ID, n)
      }
      begin(request.code, request.data, cfg)
    } catch (e: Exception) {
      cfg.endedSink?.invoke(cfg.captureId, "capture_failed")
      stopSelf(startId)
      return START_NOT_STICKY
    }
    // 強制終了されたあとに勝手に再開しない（許可のダイアログをもう一度出す必要がある）
    return START_NOT_STICKY
  }

  private fun begin(code: Int, data: Intent, cfg: CaptureConfig) {
    val myId = cfg.captureId
    // 新しい開始で、まだ解放していない取得を上書きしない。
    check(projection == null && thread == null) { "capture_busy" }
    check(owner.accepts(myId)) { "capture_cancelled" }
    cfg.relayBinding?.let { b ->
      val v = RelayPolicy.classify(b, ShareRelayHost.readBinding(applicationContext))
      check(v is Verdict.Active || v is Verdict.Paused) { "call_unavailable" }
    }
    currentCaptureId = myId
    activeService = this
    config = cfg
    val mpm = getSystemService(MediaProjectionManager::class.java)
    val p = mpm.getMediaProjection(code, data) ?: throw IllegalStateException("画面を取得できません")
    projection = p
    activeConfig = cfg
    val t = HandlerThread("disnans-screen-capture").also { it.start() }
    thread = t
    val h = Handler(t.looper)
    handler = h
    if (cfg.relayBinding != null) {
      pump = ScreenVideoPump(
        h,
        mode = { cfg.videoCodec },
        wanted = { cfg.relayWanted },
        picture = { if (flushHeld()) latest else null },
        fps = cfg.fps,
        bitrate = cfg.bitrate,
        output = { cfg.videoSink?.invoke(it) },
        failed = { cfg.videoFailedSink?.invoke(it) },
      )
    }
    // Android 14 以降は、VirtualDisplay を作る前にコールバックを登録する必要がある
    p.registerCallback(object : MediaProjection.Callback() {
      override fun onStop() {
        // 画面の共有がシステム側（ステータスバーのチップなど）で止められた。古い画面の停止は、新しい画面を止めない
        h.post {
          if (activeService !== this@CaptureService || projection !== p || config !== cfg) return@post
          cfg.endedSink?.invoke(myId, "stopped")
          stopSelf()
        }
      }
    }, h)

    val metrics = realMetrics()
    val r = min(1.0, cfg.maxEdge.toDouble() / max(metrics.widthPixels, metrics.heightPixels))
    width = max(2, ((metrics.widthPixels * r).roundToInt()) and 1.inv())
    height = max(2, ((metrics.heightPixels * r).roundToInt()) and 1.inv())
    // 持っている 1 枚（held）と、acquireLatestImage が使う 2 枚
    val ir = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
    reader = ir
    ir.setOnImageAvailableListener({ rd -> onImage(rd) }, h)
    display = p.createVirtualDisplay(
      "disnans-screen",
      width,
      height,
      metrics.densityDpi,
      DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
      ir.surface,
      null,
      h,
    )
    running = true
    DiagLog.i("[screen-capture] 開始 relay=${cfg.relayBinding != null}")
    // 画面が変わらないと新しいフレームは来ないので、一定時間ごとに最後のフレームを再送する（中継の再送は中継が行う）
    if (cfg.relayBinding == null) h.postDelayed(keepaliveTask, cfg.keepaliveMs)
  }

  private fun realMetrics(): DisplayMetrics {
    val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
    val m = DisplayMetrics()
    @Suppress("DEPRECATION")
    wm.defaultDisplay.getRealMetrics(m)
    return m
  }

  private val keepaliveTask = object : Runnable {
    override fun run() {
      val c = config ?: return
      if (latest != null && SystemClock.elapsedRealtime() - lastSentAt >= c.keepaliveMs) process(force = true)
      handler?.postDelayed(this, c.keepaliveMs / 2)
    }
  }

  /** 新しい画面が来た。最新の 1 枚だけを覚え、fps の間隔で処理する */
  private fun onImage(rd: ImageReader) {
    val image = try {
      rd.acquireLatestImage()
    } catch (e: Exception) {
      null
    } ?: return
    held?.close()
    held = null
    if (config?.needsFrames == false) {
      held = image
      return
    }
    keep(image)
    schedule()
  }

  /** 映像の 1 枚を写して覚え、閉じる */
  private fun keep(image: Image) {
    try {
      val plane = image.planes[0]
      val rowPixels = plane.rowStride / plane.pixelStride
      val full = Bitmap.createBitmap(rowPixels, height, Bitmap.Config.ARGB_8888)
      full.copyPixelsFromBuffer(plane.buffer)
      // 行の余白を切る
      val bmp = if (rowPixels == width) full else Bitmap.createBitmap(full, 0, 0, width, height).also { full.recycle() }
      latest?.recycle()
      latest = bmp
    } finally {
      image.close()
    }
  }

  private fun schedule() {
    val c = config ?: return
    if (processScheduled) return
    val wait = (1000L / c.fps) - (SystemClock.elapsedRealtime() - lastProcessAt)
    if (wait <= 0) {
      process(force = false)
    } else {
      processScheduled = true
      handler?.postDelayed({
        processScheduled = false
        process(force = false)
      }, wait)
    }
  }

  /** 写していない最新の 1 枚を写す。false は停止と同時に閉じられた */
  private fun flushHeld(): Boolean {
    val image = held ?: return true
    held = null
    return try {
      keep(image)
      true
    } catch (_: IllegalStateException) {
      false
    }
  }

  /** 最新のフレームを、変化があれば（force なら必ず）符号化して渡す */
  private fun process(force: Boolean) {
    val c = config ?: return
    // 見ている人も、表示している自分のプレビューも無ければ、画像にしない
    if (!c.needsFrames) return
    if (!flushHeld()) return
    val bmp = latest ?: return
    val now = SystemClock.elapsedRealtime()
    lastProcessAt = now
    val sample = sampleOf(bmp)
    val diff = diffOf(prevSample, sample)
    val changed = diff > c.diffThreshold || peakOf(prevSample, sample) > PEAK_THRESHOLD
    val due = c.relaySink == null && now - lastSentAt >= c.keepaliveMs
    if (!force && !changed && !due) return
    prevSample = sample
    val preview = c.previewSink
    val relay = c.relaySink
    if (preview == null && relay == null) return
    if (c.videoCodec != null) {
      if (changed) pump?.changed()
      // 画像は、表示している自分のプレビューの分だけ作る
      if (!c.previewNeeded) return
    }
    val frame = encode(bmp, c) ?: return
    lastSentAt = now
    c.deliver(frame)
  }

  /** 変化の判定に使う小さな標本（格子状に DIFF_W×DIFF_H 点の RGB） */
  private fun sampleOf(b: Bitmap): IntArray {
    val out = IntArray(DIFF_W * DIFF_H)
    for (y in 0 until DIFF_H) {
      for (x in 0 until DIFF_W) {
        out[y * DIFF_W + x] = b.getPixel((x * 2 + 1) * b.width / (DIFF_W * 2), (y * 2 + 1) * b.height / (DIFF_H * 2))
      }
    }
    return out
  }

  private fun diffOf(a: IntArray?, b: IntArray): Double {
    if (a == null || a.size != b.size) return Double.MAX_VALUE
    var sum = 0L
    for (i in b.indices) {
      sum += abs(((a[i] shr 16) and 0xff) - ((b[i] shr 16) and 0xff)) +
        abs(((a[i] shr 8) and 0xff) - ((b[i] shr 8) and 0xff)) +
        abs((a[i] and 0xff) - (b[i] and 0xff))
    }
    return sum.toDouble() / (b.size * 3)
  }

  /** 標本の 1 点ごとの差（RGB の平均）の最大 */
  private fun peakOf(a: IntArray?, b: IntArray): Int {
    if (a == null || a.size != b.size) return Int.MAX_VALUE
    var peak = 0
    for (i in b.indices) {
      val d = (abs(((a[i] shr 16) and 0xff) - ((b[i] shr 16) and 0xff)) +
        abs(((a[i] shr 8) and 0xff) - ((b[i] shr 8) and 0xff)) +
        abs((a[i] and 0xff) - (b[i] and 0xff))) / 3
      if (d > peak) peak = d
    }
    return peak
  }

  private fun encode(src: Bitmap, c: CaptureConfig): CapturedFrame? {
    var bmp = src
    var scaled: Bitmap? = null
    try {
      if (c.scale < 0.999) {
        scaled = Bitmap.createScaledBitmap(src, max(2, (src.width * c.scale).roundToInt()), max(2, (src.height * c.scale).roundToInt()), true)
        bmp = scaled
      }
      val q = (c.quality * 100).roundToInt().coerceIn(10, 100)
      val webp = c.format == "webp"
      val format = when {
        !webp -> Bitmap.CompressFormat.JPEG
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> Bitmap.CompressFormat.WEBP_LOSSY
        else -> @Suppress("DEPRECATION") Bitmap.CompressFormat.WEBP
      }
      val out = ByteArrayOutputStream()
      bmp.compress(format, q, out)
      return CapturedFrame(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP), if (webp) "image/webp" else "image/jpeg", bmp.width, bmp.height, c.captureId)
    } catch (e: Exception) {
      return null
    } finally {
      scaled?.recycle()
    }
  }

  override fun onDestroy() {
    val c = config
    if (c != null) DiagLog.i("[screen-capture] 停止")
    if (activeService === this) {
      activeService = null
      running = false
      currentCaptureId = 0L
      activeConfig = null
    }
    config = null
    c?.relaySink = null
    c?.videoSink = null
    c?.videoFailedSink = null
    c?.previewSink = null
    c?.endedSink?.invoke(c.captureId, "service_destroyed")
    c?.endedSink = null
    handler?.removeCallbacksAndMessages(null)
    try {
      display?.release()
    } catch (_: Exception) {
    }
    try {
      reader?.close()
    } catch (_: Exception) {
    }
    held = null
    try {
      projection?.stop()
    } catch (_: Exception) {
    }
    // 符号化器は、使うスレッドで閉じる（quitSafely は、ここまでに積んだ分を実行する）。符号化が読んでいる最後の
    // 画面も、その後に捨てる
    val p = pump
    val last = latest
    pump = null
    latest = null
    if (p == null || handler?.post { p.release(); last?.recycle() } != true) last?.recycle()
    thread?.quitSafely()
    display = null
    reader = null
    projection = null
    thread = null
    handler = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  private fun notification(): Notification {
    val open = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    } ?: Intent()
    val pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val stop = PendingIntent.getService(
      this,
      1,
      Intent(this, CaptureService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    // 通話の通知（notifier プラグイン）のアイコンがあれば同じものを使う
    val icon = resources.getIdentifier("disnans_notification", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.ic_menu_view
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(icon)
      .setContentTitle("画面を共有しています")
      .setContentText("停止するには、通話のバーの共有ボタンか、この通知の「停止」を押します")
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setContentIntent(pi)
      .addAction(0, "停止", stop)
      .build()
  }

  private fun createChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(CHANNEL, "画面共有", NotificationManager.IMPORTANCE_LOW).apply {
        description = "画面を共有している間、表示する"
        setShowBadge(false)
      }
    )
  }
}
