package dev.disnans.screen

import android.graphics.Bitmap
import android.os.Handler
import android.os.SystemClock
import android.util.Base64
import dev.disnans.notifier.DiagLog

/**
 * 画面の動画を作る側（1 回の画面取得）。取得のスレッドだけで使う。いつ作るかは [VideoDriver] が決める。
 * 中継に渡した 1 枚が手放されるまで、次を作らない（送信待ちが多い間は、画面の変化を飛ばす）。
 * 符号化器が使えなければ [failed] を呼ぶ（中継が、別の方式か画像に替える）。
 */
class ScreenVideoPump(
  private val handler: Handler,
  /** 中継が求める方式（null は画像） */
  private val mode: () -> String?,
  /** 見ている人がいる */
  private val wanted: () -> Boolean,
  private val picture: () -> Bitmap?,
  private val fps: Int,
  private val bitrate: Int,
  private val output: (EncodedVideo) -> Unit,
  private val failed: (String) -> Unit,
) {
  private var driver = VideoDriver()
  private val scale = VideoScale()
  private var codec: String? = null
  private val unusable = HashSet<String>()
  private var encoder: ScreenVideoEncoder? = null
  private var openedAt = 0L
  private var unsent = 0
  private var unsentSince = 0L
  private val task = Runnable { pump() }

  fun changed() {
    follow()
    driver.changed()
    pump()
  }

  fun key() {
    follow()
    driver.wantKey()
    pump()
  }

  /** 中継が 1 枚を手放した（sent は送り切った） */
  fun done(sent: Boolean) {
    if (sent) scale.sent()
    if (unsent > 0) unsent--
    unsentSince = SystemClock.elapsedRealtime()
    pump()
  }

  /** 中継が、大きすぎて送らなかった */
  fun tooLarge(chars: Int) {
    if (unsent > 0) unsent--
    val c = codec ?: return
    if (!scale.tooLarge(chars, SystemClock.elapsedRealtime())) {
      fail(c, "frame_too_large")
      return
    }
    driver.wantKey()
    pump()
  }

  /** 方式か、見ている人の有無が変わった */
  fun sync() = pump()

  fun release() {
    handler.removeCallbacks(task)
    close()
    codec = null
  }

  private fun follow() {
    val now = mode()?.takeIf { it !in unusable }
    if (now == codec) return
    close()
    codec = now
    driver = VideoDriver()
    unsent = 0
    // いまの画面を、新しい形で送る
    if (now != null) driver.changed()
  }

  private fun pump() {
    handler.removeCallbacks(task)
    follow()
    val c = codec ?: return
    if (!wanted()) {
      close()
      return
    }
    val now = SystemClock.elapsedRealtime()
    if (unsent > 0 && now - unsentSince >= VideoRules.UNSENT_LIMIT_MS) unsent = 0
    val e = encoder
    if (e != null && !e.used && now - openedAt >= VideoRules.TIMEOUT_MS) {
      fail(c, "no_input")
      return
    }
    when (val step = driver.next(now, 1000L / fps, unsent > 0 || (e != null && !e.hasInput))) {
      VideoStep.Idle -> {}
      is VideoStep.Wait -> handler.postDelayed(task, step.ms.coerceAtLeast(1L))
      is VideoStep.Draw -> draw(c, step.key, now)
      VideoStep.Restart -> {
        close()
        handler.post(task)
      }
      VideoStep.Fail -> fail(c, "no_output")
    }
  }

  private fun draw(c: String, key: Boolean, now: Long) {
    val source = picture() ?: return
    val choice = ScreenEncoders.choice(c)
    if (choice == null) {
      fail(c, "no_encoder")
      return
    }
    try {
      val (w, h) = VideoRules.size(source.width, source.height, scale.current(now), choice.maxWidth, choice.maxHeight)
      var e = encoder
      if (e != null && (e.width != w || e.height != h)) {
        close()
        e = null
      }
      if (e == null) {
        e = ScreenVideoEncoder(choice, w, h, bitrate, fps, handler, { pump() }, ::packet, ::broke)
        encoder = e
        openedAt = now
        DiagLog.i("[screen-video] 符号化を開始 $c ${w}x$h")
      }
      // 作った直後は、入力の枠が空くと pump が呼ばれる
      if (!e.hasInput) {
        handler.postDelayed(task, 1000L / fps)
        return
      }
      val wantKey = key || !e.used
      e.encode(source, wantKey, now * 1000)
      driver.drew(now, wantKey)
      handler.postDelayed(task, 1000L / fps)
    } catch (t: Throwable) {
      // メモリ不足も、画像に戻す
      fail(c, t.javaClass.simpleName)
    }
  }

  private fun packet(from: ScreenVideoEncoder, data: ByteArray, key: Boolean) {
    if (from !== encoder) return
    driver.output(key)
    if (unsent++ == 0) unsentSince = SystemClock.elapsedRealtime()
    output(EncodedVideo(from.codec, Base64.encodeToString(data, Base64.NO_WRAP), key, if (key) from.matrix else null))
    pump()
  }

  private fun broke(from: ScreenVideoEncoder, reason: String) {
    if (from === encoder) fail(from.codec, reason)
  }

  private fun fail(c: String, reason: String) {
    DiagLog.w("[screen-video] $c を使えません: $reason")
    unusable.add(c)
    handler.removeCallbacks(task)
    close()
    codec = null
    failed(c)
  }

  private fun close() {
    encoder?.close()
    encoder = null
    driver.restarted()
  }
}
