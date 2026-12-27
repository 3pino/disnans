package dev.disnans.screen

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/*
 * 画面の動画（screen.video）の純粋な部分。Android の型は使わない。時刻は呼び出し側が渡す。
 * 規則は PC の送信側（lib/call/screen/sender.ts）と同じ（development/design/call-screen.md の「動画の送信」）。
 */

object VideoRules {
  val CODECS = listOf("vp9", "vp8")
  /**
   * 1 かけらの base64 の文字数。送信待ちの上限（8 KiB）に足しても、音声を捨てる上限（32 KiB）まで、音声 5 枚
   * （250 ms）分が残る大きさ
   */
  const val CHUNK_CHARS = 12 * 1024
  /** サーバーは、送信待ちが 32 件を超える受け手への映像を捨てる */
  const val MAX_CHUNKS = 24
  const val MAX_FRAME_CHARS = CHUNK_CHARS * MAX_CHUNKS
  /** 頼まれたキーフレームは、多くてもこの時間に 1 回 */
  const val KEY_COOLDOWN_MS = 1000L
  /** 画面が変わった後に、画質を上げるために足す枚数 */
  const val SETTLE_FRAMES = 2
  /** 最後のフレームの後、この時間で番号（vq）を伝える */
  const val TAIL_MS = 400L
  /** この時間出力が無い符号化器は、使えない */
  const val TIMEOUT_MS = 3000L
  /** 出力が無いまま、この時間がたったら、もう一度入れる（次が入るまで出さない符号化器がある） */
  const val REDRAW_MS = 1000L
  /** キーフレームを頼んだ後に、差分のフレームがこの数だけ出たら、符号化器を作り直す */
  const val KEY_MISSES = 3
  /** 作り直してもキーフレームが出ないまま、この回数を超えたら、使えない */
  const val MAX_RESTARTS = 2
  /** 中継に渡した 1 枚が、この時間たっても手放されなければ、待つのをやめる */
  const val UNSENT_LIMIT_MS = 10_000L
  /** 大きすぎるフレームがこの数続いたら、やめる */
  const val OVERSIZE_GIVE_UP = 3
  const val LEAST_SCALE = 0.25
  const val FULL_SIZE_RETRY_MS = 60_000L

  /**
   * 色の変換。Linux の WebKitGTK は VP8 の指定を使わず、高さが 576 を超えると BT.709、
   * 以下は BT.601 として表示するので、同じ区別にする
   */
  fun matrixForHeight(height: Int): String = if (height > 576) "bt709" else "smpte170m"

  /** 使う順。ハードウェアの VP9、ハードウェアの VP8、ソフトウェアは CPU の少ない VP8 が先 */
  fun order(hardware: Set<String>, software: Set<String>): List<String> =
    (CODECS.filter { it in hardware } + listOf("vp8", "vp9").filter { it in software }).distinct()

  /**
   * 符号化する大きさ。符号化器の上限に収め、両辺を 16 の倍数にする（16 の倍数でない入力を崩す符号化器がある。縦横比の
   * ずれは、1 辺につき 8 px まで）
   */
  fun size(width: Int, height: Int, scale: Double, maxWidth: Int, maxHeight: Int): Pair<Int, Int> {
    val s = min(scale, min(maxWidth.toDouble() / width, maxHeight.toDouble() / height))
    fun align(v: Double, limit: Int) = (v / 16).roundToInt().coerceIn(1, max(1, limit / 16)) * 16
    return Pair(align(width * s, maxWidth), align(height * s, maxHeight))
  }

  /** ARGB（Bitmap.getPixels の形）から、限定レンジの I420。幅と高さは偶数。色差は 4 画素の平均 */
  fun argbToI420(argb: IntArray, width: Int, height: Int, matrix: String, y: ByteArray, u: ByteArray, v: ByteArray) {
    val hd = matrix == "bt709"
    val yr = if (hd) 47 else 66
    val yg = if (hd) 157 else 129
    val yb = if (hd) 16 else 25
    val ur = if (hd) -26 else -38
    val ug = if (hd) -86 else -74
    val vg = if (hd) -102 else -94
    val vb = if (hd) -10 else -18
    var c = 0
    for (row in 0 until height step 2) {
      for (col in 0 until width step 2) {
        var r = 0
        var g = 0
        var b = 0
        for (k in 0 until 4) {
          val i = (row + (k shr 1)) * width + col + (k and 1)
          val p = argb[i]
          val pr = (p shr 16) and 0xff
          val pg = (p shr 8) and 0xff
          val pb = p and 0xff
          y[i] = (((yr * pr + yg * pg + yb * pb + 128) shr 8) + 16).toByte()
          r += pr
          g += pg
          b += pb
        }
        r = (r + 2) shr 2
        g = (g + 2) shr 2
        b = (b + 2) shr 2
        u[c] = (((ur * r + ug * g + 112 * b + 128) shr 8) + 128).toByte()
        v[c] = (((112 * r + vg * g + vb * b + 128) shr 8) + 128).toByte()
        c++
      }
    }
  }
}

/** 符号化した 1 枚（data は base64、matrix はキーフレームの色の変換） */
class EncodedVideo(val codec: String, val data: String, val key: Boolean, val matrix: String? = null)

/** 大きすぎるフレームの後の縮小 */
class VideoScale {
  private var scale = 1.0
  private var shrunkAt = 0L
  private var oversized = 0

  /** 1 枚が大きすぎた。続きすぎたら false（やめる） */
  fun tooLarge(chars: Int, nowMs: Long): Boolean {
    if (++oversized >= VideoRules.OVERSIZE_GIVE_UP) {
      oversized = 0
      return false
    }
    // 次のキーフレームが収まる大きさに、少し余裕を持たせる
    scale = max(VideoRules.LEAST_SCALE, scale * sqrt(VideoRules.MAX_FRAME_CHARS.toDouble() / chars) * 0.9)
    shrunkAt = nowMs
    return true
  }

  /** 1 枚を送り切った */
  fun sent() {
    oversized = 0
  }

  fun current(nowMs: Long): Double {
    if (scale < 1.0 && nowMs - shrunkAt >= VideoRules.FULL_SIZE_RETRY_MS) scale = 1.0
    return scale
  }
}

/** 次にすること */
sealed class VideoStep {
  /** 何かが変わるまで、することがない */
  object Idle : VideoStep()
  class Wait(val ms: Long) : VideoStep()
  /** 最新の画面を符号化器に入れる。key はキーフレームを頼む */
  class Draw(val key: Boolean) : VideoStep()
  /** 頼んだキーフレームが出てこないので、符号化器を作り直す */
  object Restart : VideoStep()
  /** 出力が無いので、使えない */
  object Fail : VideoStep()
}

/**
 * いつ画面を符号化器に入れるか。画面が変わったときに入れ、静止したら 2 枚足して止める。
 * 1 つの符号化の方式につき 1 つ作る。1 本のスレッドから使う
 */
class VideoDriver {
  private var dirty = false
  private var settle = 0
  private var keyWanted = false
  private var keyAsked = false
  private var misses = 0
  private var restarts = 0
  private var drawnAt: Long? = null
  private var keyAt: Long? = null
  private var silentSince: Long? = null

  fun changed() {
    dirty = true
  }

  fun wantKey() {
    keyWanted = true
  }

  /** 符号化器を作り直した（最初のフレームはキーフレーム） */
  fun restarted() {
    silentSince = null
    keyAsked = false
    misses = 0
  }

  fun next(nowMs: Long, intervalMs: Long, busy: Boolean): VideoStep {
    val silent = silentSince
    if (silent != null && nowMs - silent >= VideoRules.TIMEOUT_MS) return VideoStep.Fail
    val keyIn = keyAt?.let { it + VideoRules.KEY_COOLDOWN_MS - nowMs } ?: 0L
    val keyDue = keyWanted && keyIn <= 0
    val redrawIn = if (silent == null) Long.MAX_VALUE else (drawnAt ?: nowMs) + VideoRules.REDRAW_MS - nowMs
    if (!dirty && settle == 0 && !keyDue && redrawIn > 0) {
      var wait = if (silent == null) Long.MAX_VALUE else min(redrawIn, silent + VideoRules.TIMEOUT_MS - nowMs)
      if (keyWanted) wait = min(wait, keyIn)
      return if (wait == Long.MAX_VALUE) VideoStep.Idle else VideoStep.Wait(wait)
    }
    if (busy) return VideoStep.Wait(intervalMs)
    val due = drawnAt?.let { it + intervalMs - nowMs } ?: 0L
    if (due > 0) return VideoStep.Wait(due)
    if (keyDue && misses >= VideoRules.KEY_MISSES) return if (++restarts > VideoRules.MAX_RESTARTS) VideoStep.Fail else VideoStep.Restart
    return VideoStep.Draw(keyDue)
  }

  /** 画面を入れた。key はキーフレームを頼んだ（作ったばかりの符号化器を含む） */
  fun drew(nowMs: Long, key: Boolean) {
    if (silentSince == null) silentSince = nowMs
    drawnAt = nowMs
    settle = if (dirty) VideoRules.SETTLE_FRAMES else max(0, settle - 1)
    dirty = false
    if (key) {
      keyAt = nowMs
      keyAsked = true
    }
  }

  /** 符号化器が 1 枚出した */
  fun output(key: Boolean) {
    silentSince = null
    if (key) {
      keyWanted = false
      keyAsked = false
      misses = 0
      restarts = 0
    } else if (keyAsked) {
      misses++
    }
  }
}
