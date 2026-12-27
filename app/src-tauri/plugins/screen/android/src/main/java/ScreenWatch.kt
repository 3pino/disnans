package dev.disnans.screen

/*
 * 映像を見ているかの合図（screen.watch `{"on": …}`）の純粋な部分。JS の lib/call/screen/watch.ts と同じ規則と同じ時間。
 * Android の型も、通話の実物も使わない。時刻は呼び出し側が渡す。
 */

/** 画面共有・カメラ共有のイベント名（JS の receiver.svelte.ts と同じ） */
object ScreenEvents {
  const val FRAME = "screen.frame"
  const val STATE = "screen.state"
  const val WATCH = "screen.watch"
  const val VIDEO = "screen.video"
  const val KEY = "screen.key"
}

object WatchTiming {
  /** 見ている・見ていないを送る間隔 */
  const val SEND_MS = 3000L
  /** 変わった合図は、取りこぼしに備えて、この時間の後にもう一度送る */
  const val REPEAT_MS = 1000L
  /** 最後に「見ている」を受けてから、送りを止めるまでの時間 */
  const val GRACE_MS = 10_000L
  /** これより長く合図の無い相手は、見ているとみなす */
  const val STALE_MS = 10_000L
  /** 受け手が共有者を忘れるまで（JS の SHARER_TIMEOUT_MS と同じ） */
  const val SHARER_TIMEOUT_MS = 10_000L
}

/**
 * 送信側が覚える、相手（通話の peer）ごとの合図。
 * 合図の無い相手（古い版・入った直後・つなぎ直した直後）と、合図の途切れた相手は、見ているとみなす。
 */
class Audience {
  private class Viewer(val on: Boolean, val at: Long, val watchedAt: Long?, val codecs: List<String>)

  private val viewers = HashMap<String, Viewer>()

  /** 合図を記録する。その相手が見始めた（前は見ていない・合図が無い・途切れていた）なら true。codecs are what the peer can decode */
  fun note(peer: String, on: Boolean, nowMs: Long, codecs: List<String> = emptyList()): Boolean {
    val before = viewers[peer]
    // 見るのをやめた時刻も「見ていた」に数える
    val watchedAt = if (on || before?.on == true) nowMs else before?.watchedAt
    viewers[peer] = Viewer(on, nowMs, watchedAt, codecs)
    return on && (before == null || !before.on || nowMs - before.at > WatchTiming.STALE_MS)
  }

  /** いなくなった相手を忘れる */
  fun retain(peers: Set<String>) {
    viewers.keys.retainAll(peers)
  }

  /** 全員を「合図が無い」に戻す */
  fun reset() = viewers.clear()

  /** だれかが見ているかもしれない（peers は自分以外の参加者。いなければ false） */
  fun wanted(peers: Set<String>, nowMs: Long): Boolean = peers.any { peer ->
    val v = viewers[peer]
    v == null || v.on || nowMs - v.at > WatchTiming.STALE_MS ||
      (v.watchedAt != null && nowMs - v.watchedAt < WatchTiming.GRACE_MS)
  }

  /** 相手の全員が screen.watch を送る版 */
  fun supported(peers: Set<String>): Boolean = peers.isNotEmpty() && peers.all { it in viewers }

  /**
   * peers の全員が復号できる動画の方式（mine の順）。1 人でも伝えていなければ（古い版・合図がまだ無い）null：
   * 画像で送る
   */
  fun videoCodec(peers: Set<String>, mine: List<String>): String? {
    if (peers.isEmpty()) return null
    return mine.firstOrNull { codec -> peers.all { viewers[it]?.codecs?.contains(codec) == true } }
  }
}

/** このデバイスが他の人の映像を見ているかを、いつ伝えるか */
class ViewerWatch {
  /** 共有者の peer と、最後に届いた時刻 */
  private val sharers = HashMap<String, Long>()
  private var sentOn: Boolean? = null
  private var sentAt = 0L
  private var repeat = false
  private var sentCodecs: List<String> = emptyList()

  /** Video codecs the page can decode. Only known names are kept, so they can go into JSON as they are */
  var codecs: List<String> = emptyList()
    set(value) {
      field = KNOWN_CODECS.filter { it in value }
    }

  /** The screen.watch payload */
  fun payload(on: Boolean): String =
    if (codecs.isEmpty()) "{\"on\":$on}" else "{\"on\":$on,\"codecs\":[" + codecs.joinToString(",") { "\"$it\"" } + "]}"

  /** 画面（JS）が他の人の映像を表示している */
  var shown = false

  /** アプリの画面が表示されている（小窓を含む） */
  var visible = true

  val hasSharers: Boolean get() = sharers.isNotEmpty()

  fun sharing(peer: String, on: Boolean, nowMs: Long) {
    if (!on) {
      sharers.remove(peer)
      return
    }
    // 新しい共有者には、すぐ伝える
    if (sharers.put(peer, nowMs) == null) sentOn = null
  }

  fun members(others: Set<String>) {
    sharers.keys.retainAll(others)
  }

  fun reset() {
    sharers.clear()
    sentOn = null
  }

  /** いま送る値（送ったことにする）。送らないときは null */
  fun due(nowMs: Long): Boolean? {
    sharers.values.removeAll { nowMs - it > WatchTiming.SHARER_TIMEOUT_MS }
    if (sharers.isEmpty()) {
      sentOn = null
      return null
    }
    val on = shown && visible
    if (sentOn == on && sentCodecs == codecs) {
      val since = nowMs - sentAt
      if (since < WatchTiming.SEND_MS && !(repeat && since >= WatchTiming.REPEAT_MS)) return null
      repeat = false
    } else {
      sentOn = on
      sentCodecs = codecs
      repeat = true
    }
    sentAt = nowMs
    return on
  }

  /** 次に送るまでの時間 */
  fun nextDelay(nowMs: Long): Long {
    val at = sentAt + if (repeat) WatchTiming.REPEAT_MS else WatchTiming.SEND_MS
    return (at - nowMs).coerceIn(100L, WatchTiming.SEND_MS)
  }

  private companion object {
    val KNOWN_CODECS = listOf("vp9", "vp8")
  }
}
