package dev.disnans.screen

import kotlin.math.max
import kotlin.math.min

/*
 * 画面の中継（ネイティブ）の純粋な部分。Android の型も、通話の実物も使わない。
 * 数値と形は、受け手（JS の lib/call/screen/protocol.ts の FrameAssembler / parseChunk）に合わせる。
 * 1 本のスレッド（中継の実行）から呼ぶ前提。時刻は呼び出し側が渡す（テストで進める）。
 */

object RelayLimits {
  /** 1 かけらの上限（base64 の文字数）。音声の送信の余裕を残すため小さめ */
  const val CHUNK_CHARS = 8 * 1024
  /** 受け手が受け取るかけらの数の上限（protocol.ts の MAX_CHUNKS） */
  const val MAX_CHUNKS = 64
  /** 1 フレームの上限（base64 の文字数）。これを超えたら捨てて、画質を下げるよう頼む */
  const val MAX_FRAME_CHARS = CHUNK_CHARS * MAX_CHUNKS
  /** 送る前に、まだ送信待ちのバイトがこれ以下であること（ライブの値で判断する） */
  const val QUEUE_LIMIT_BYTES = 8L * 1024
  const val HEARTBEAT_MS = 3000L
  /** 画面が変わらないときの再送。screen.watch を送らない版の相手がいるとき */
  const val KEEPALIVE_MS = 5000L
  /** 相手の全員が screen.watch を送る版のときの再送: 変化の後に 1 回と、その後の間隔（pacing.ts と同じ） */
  const val SETTLE_MS = 2000L
  const val STATIC_MS = 30_000L
  /** 途中で捨てた画像を、短い間隔で再送する回数（sender.ts と同じ） */
  const val MAX_CUT_RESENDS = 3
  const val RETRY_MS = 30L
  /** 動画のかけらは、送信待ちが減るのを短い間隔で見直す（途中で捨てないので、遅いと次のフレームが遅れる） */
  const val VIDEO_RETRY_MS = 10L
  /** 通話が一覧に居ない（回復中など）あいだ、状態を見直す間隔 */
  const val PAUSED_POLL_MS = 1000L
  /** 途中のフレームを、この時間を過ぎたら捨てる（新しいフレームに替える） */
  const val EXPIRY_MS = 2000L
  /** 画質を下げるよう頼むのは、この間隔より速くはしない */
  const val OVERSIZE_GAP_MS = 2000L
  /** constants.ts の SERVER_BUDGET_KBPS と同じ */
  const val BUDGET_KBPS = 2400.0
  /** pacing.ts の MAX_DELAY_MS と同じ */
  const val MAX_DELAY_MS = 5000L
  /** pacing.ts の MIN_QUALITY / MIN_SCALE と同じ */
  const val MIN_QUALITY = 0.35
  const val MIN_SCALE = 0.4
  const val NAME_MAX_CHARS = 64
  /** 追加状態の JSON 全体（{} を含む）の上限（UTF-8 のバイト） */
  const val STATE_EXTRA_MAX_BYTES = 256
}

/** 送る側と受け手の間の、通話の結び（session と generation）。ID は表示しない */
data class RelayBinding(
  val session: String,
  val generation: Long,
  val joined: Boolean,
  val listed: Boolean,
  val wanted: Boolean,
) {
  /** 送ってよい状態（参加中で、一覧にあり、待っている） */
  val active: Boolean get() = wanted && joined && listed
}

data class RelayEmit(val ok: Boolean, val code: String? = null)

/**
 * 通話の読み取り。Unavailable は「読めなかった」（通話が終わったとは限らない）。NoCall は、読めて通話が無いと確認したとき。
 */
sealed class BindingRead {
  object Unavailable : BindingRead()
  object NoCall : BindingRead()
  /** others は自分以外の参加者（分からなければ null）、self は自分の peer */
  class Call(val binding: RelayBinding, val others: Set<String>? = null, val self: String? = null) : BindingRead()
}

/** 受け手に見せる f の番号。プロセス全体で増え続けること（画面取得をまたいでも戻さない） */
interface FrameIdSource {
  fun next(): Long
}

/** 時計の値から始まる、増えていくだけの番号（JS の安全な整数の内に収まる） */
class FrameIdAllocator(seed: Long, private val clock: () -> Long = { seed }) : FrameIdSource {
  private val last = java.util.concurrent.atomic.AtomicLong(seed)
  override fun next(): Long {
    while (true) {
      val before = last.get()
      val next = max(before + 1, clock())
      if (last.compareAndSet(before, next)) return next
    }
  }
}

/** 中継が使うインターフェース（実物は ShareRelayHost。テストでは偽物）。UI のコールバックは呼ばない */
interface RelayPort {
  /** 通話の読み取り（読むだけ） */
  fun binding(): BindingRead
  /** 世代つきの送信（Host が世代を実行の中で確認する）。name は frame・state・screen.video のどれか */
  fun emit(b: RelayBinding, name: String, payloadJson: String): RelayEmit
  /** 送信待ちのバイト数。読めないときは null（送らずに待つ。0 とは扱わない） */
  fun queuedBytes(): Long?
  /** 1 フレームが大きすぎた。画質を下げてよいと伝える（上限は呼び出し側で守る） */
  fun onOversize()
  /** 中継が終わった（同じ code を 1 回だけ） */
  fun onEnded(code: String)
  /** 見ている人の有無が変わった。false の間は画像が要らない。true になったら、いまの画面を 1 枚受け取りたい */
  fun onDemand(wanted: Boolean) {}
  /** 送る形が変わった。codec の動画を作るか、null なら画像（いまの画面を 1 枚受け取りたい） */
  fun onVideoMode(codec: String?) {}
  /** 動画のキーフレームが要る */
  fun onKeyWanted() {}
  /** 受け取った動画 1 枚を手放した（sent は送り切った）。取得側は、手放すまで次を作らない */
  fun onVideoDone(sent: Boolean) {}
  /** 動画 1 枚が大きすぎて送らない（手放したことも兼ねる） */
  fun onVideoTooLarge(chars: Int) {}
}

/** 固定の名前だけを数える（ID やペイロードは入れない） */
enum class RelayCount(val wire: String) {
  PRODUCED("produced"),
  ENQUEUED("enqueued"),
  SENT_CHUNKS("sent_chunks"),
  SENT_FRAMES("sent_frames"),
  DROPPED_REPLACED("dropped_replaced"),
  DROPPED_OVERSIZE("dropped_oversize"),
  DROPPED_INVALID("dropped_invalid"),
  DROPPED_EXPIRED("dropped_expired"),
  DROPPED_REFUSED("dropped_refused"),
  DROPPED_PAUSED("dropped_paused"),
  STATE_SENT("state_sent"),
  KEEPALIVE("keepalive"),
  QUERY("query"),
  MEMBER_ANNOUNCE("member_announce"),
  PAUSED("paused"),
  QUEUE_WAIT("queue_wait"),
  EMIT_REFUSED("emit_refused"),
  BINDING_UNAVAILABLE("binding_unavailable"),
  QUEUE_UNKNOWN("queue_unknown"),
  /** 見る人がいなくて送らなかった画像 */
  UNWATCHED("unwatched"),
  /** 送り切った動画の枚数 */
  VIDEO_FRAMES("video_frames"),
  /** 送らなかった動画の枚数 */
  VIDEO_DROPPED("video_dropped"),
  /** 送った画像と動画の base64 の文字数（通信量の目安） */
  SENT_CHARS("sent_chars"),
}

class RelayCounters {
  private val values = LongArray(RelayCount.values().size)

  fun inc(c: RelayCount) {
    values[c.ordinal]++
  }

  fun add(c: RelayCount, n: Int) {
    values[c.ordinal] += n.toLong()
  }

  fun get(c: RelayCount): Long = values[c.ordinal]

  /** 固定の順で「名前=数」を並べる（ログ用） */
  fun line(): String = RelayCount.values().joinToString(" ") { "${it.wire}=${values[it.ordinal]}" }
}

sealed class Verdict {
  object Active : Verdict()
  object Paused : Verdict()
  /** 読めなかった。通話の終わりとは扱わない（送らずに待つ） */
  object Unavailable : Verdict()
  class Ended(val code: String) : Verdict()
}

/** 中継の判断（純粋）。通話の状態がどう変わったかで、続ける・待つ・終わる を決める */
object RelayPolicy {
  /** 読めて通話があるときの、その通話 */
  fun callOf(r: BindingRead): RelayBinding? = (r as? BindingRead.Call)?.binding

  /** 始めてよい（参加中・一覧・待っている）か */
  fun startable(now: RelayBinding?): Boolean = now != null && now.active

  /** 許可のあとの確認。始めたときと同じ通話（session と generation）で、いまも送ってよいこと */
  fun revalidate(pending: RelayBinding, r: BindingRead): Boolean {
    val now = callOf(r) ?: return false
    return now.session == pending.session && now.generation == pending.generation && now.active
  }

  /** 送っている通話の、いまの状態。終わりは、通話が無いと確認したとき（NoCall）か、別の通話になったときだけ */
  fun classify(bound: RelayBinding, r: BindingRead): Verdict = when (r) {
    BindingRead.Unavailable -> Verdict.Unavailable
    BindingRead.NoCall -> Verdict.Ended("call_ended")
    is BindingRead.Call -> {
      val now = r.binding
      when {
        now.session != bound.session || now.generation != bound.generation -> Verdict.Ended("call_changed")
        !now.wanted -> Verdict.Ended("call_stopped")
        !(now.joined && now.listed) -> Verdict.Paused
        else -> Verdict.Active
      }
    }
  }

  /** JS が動き続ける必要があるのは、小窓か、中継でない取得（JS が画像を受け取る）のときだけ */
  fun keepWebViewActive(inPip: Boolean, capturing: Boolean, nativeRelay: Boolean): Boolean =
    inPip || (capturing && !nativeRelay)

  /** 画面（JS の表示）に見せてよい状態か。前面、または小窓 */
  fun previewVisible(resumed: Boolean, inPip: Boolean): Boolean = resumed || inPip

  /** JS へ途中の画像を渡してよいか。中継のときは、見えているときだけ */
  fun deliverPreview(relayOn: Boolean, previewVisible: Boolean): Boolean = !relayOn || previewVisible
}

/** 間隔と画質の計算（pacing.ts の nextInterval / tuneQuality と同じ式） */
object RelayPacing {
  fun intervalMs(fps: Int, chunks: Int, b64Chars: Int): Long {
    val byFps = 1000.0 / max(fps, 1)
    val weight = chunks + b64Chars / 1024.0
    val byBudget = weight / RelayLimits.BUDGET_KBPS * 1000.0
    return kotlin.math.ceil(min(RelayLimits.MAX_DELAY_MS.toDouble(), max(byFps, byBudget))).toLong()
  }

  /** 一段階だけ画質を下げる。下限に着いていれば null（それ以上は下げない） */
  fun lowerQuality(quality: Double, scale: Double): Pair<Double, Double>? = when {
    quality > RelayLimits.MIN_QUALITY + 1e-9 ->
      Pair(max(RelayLimits.MIN_QUALITY, quality - 0.1), scale)
    scale > RelayLimits.MIN_SCALE + 1e-9 ->
      Pair(quality, max(RelayLimits.MIN_SCALE, scale * 0.8))
    else -> null
  }
}

object RelayWire {
  /** base64 の文字だけか（JSON に入れても escape が要らない） */
  fun isBase64(s: String): Boolean {
    if (s.isEmpty()) return false
    for (c in s) {
      val ok = (c in 'A'..'Z') || (c in 'a'..'z') || (c in '0'..'9') || c == '+' || c == '/' || c == '='
      if (!ok) return false
    }
    return true
  }

  /** 1 かけらの payload（受け手の parseChunk の形: 整数 f, i, n と文字列 d） */
  fun chunkJson(frameId: Long, index: Int, total: Int, data: String): String {
    val from = index * RelayLimits.CHUNK_CHARS
    val to = min(data.length, from + RelayLimits.CHUNK_CHARS)
    return "{\"f\":$frameId,\"i\":$index,\"n\":$total,\"d\":\"" + data.substring(from, to) + "\"}"
  }

  /** screen.video の 1 かけら（受け手の parseVideoChunk の形）。m（色の変換）はキーフレームのみ */
  fun videoJson(frameId: Long, seq: Long, frame: EncodedVideo, index: Int, total: Int, chunkChars: Int = VideoRules.CHUNK_CHARS): String {
    val from = index * chunkChars
    val to = min(frame.data.length, from + chunkChars)
    val matrix = if (frame.key && frame.matrix != null) ",\"m\":\"${frame.matrix}\"" else ""
    return "{\"f\":$frameId,\"q\":$seq,\"k\":${if (frame.key) 1 else 0},\"c\":\"${frame.codec}\"$matrix,\"i\":$index,\"n\":$total,\"d\":\"" +
      frame.data.substring(from, to) + "\"}"
  }
}

/**
 * 送る側の本体（1 回の画面の共有）。latest（1 枚）と in-flight（1 枚）だけを持つ。
 * 1 回の step で、かけら 1 つだけを送る（待つときは短く戻る）。
 * 見ている人がいない間（自分だけを含む）は、状態の通知だけを送る。
 * 他の参加者の全員が同じ動画の方式を復号できる間は、画像の代わりに取得側で符号化した動画を送る（codecs はこのデバイスが
 * 符号化できる方式を、使う順に並べたもの。空ならいつも画像）。送った動画のかけらは途中で捨てない。
 */
class ShareRelay(
  private val config: RelayConfig,
  private val fps: Int,
  private val port: RelayPort,
  private val ids: FrameIdSource = FrameIdAllocator(System.currentTimeMillis()),
  private val codecs: () -> List<String> = { emptyList() },
  /** 送り切った最後の動画の番号。画面取得をまたいでも、飛ばずに増える */
  private val videoSeq: java.util.concurrent.atomic.AtomicLong = java.util.concurrent.atomic.AtomicLong(-1),
) {
  val counters = RelayCounters()

  private var bound: RelayBinding? = null
  private var running = false
  private var paused = false
  private var members: Set<String> = emptySet()
  private var needAnnounce = false
  private var latest: String? = null
  private var lastData: String? = null
  private var sending: Sending? = null
  private var nextFrameAt = 0L
  /** 最後に画像を送り終えた（またはあきらめた）時刻 */
  private var lastFrameAt = 0L
  private var lastStateAt = 0L
  private var oversizeAt: Long? = null
  private val audience = Audience()
  /** 見ている人がいる */
  private var demand = true
  /** latest が、変わらない画面の再送 */
  private var resending = false
  /** 変化の後の再送がまだ */
  private var settling = false
  /** 続けて途中で捨てた回数 */
  private var cuts = 0
  /** 送っている動画の方式（null は画像） */
  private var videoCodec: String? = null
  /** この共有で使えなかった方式 */
  private val failedCodecs = HashSet<String>()
  private val videos = ArrayDeque<EncodedVideo>()
  /** 動画が 1 枚欠けたので、キーフレームまで送れない */
  private var broken = false
  /** 今の方式で送り切った最後の番号（screen.state の vq） */
  private var sentSeq: Long? = null
  /** 最後の番号を伝える時刻 */
  private var tailAt: Long? = null
  private var self: String? = null

  private class Sending(val frameId: Long, val data: String, val chunks: Int, val startedAt: Long, val video: VideoHead? = null) {
    var next = 0
  }

  private class VideoHead(val seq: Long, val frame: EncodedVideo)

  val isRunning: Boolean get() = running

  /**
   * 始める。通話が送ってよい状態のときだけ（呼び出し側は許可のあとに確認し直す）。
   * 受け手に見せる f は ids から取る（画面取得をまたいでも戻さない）。
   */
  fun start(b: RelayBinding, nowMs: Long, members: Set<String>): Boolean {
    if (running || !RelayPolicy.startable(b)) return false
    bound = b
    running = true
    paused = false
    this.members = members
    needAnnounce = true
    latest = null
    lastData = null
    sending = null
    nextFrameAt = nowMs
    lastFrameAt = nowMs
    lastStateAt = nowMs - RelayLimits.HEARTBEAT_MS
    audience.reset()
    demand = true
    resending = false
    settling = false
    cuts = 0
    videoCodec = null
    failedCodecs.clear()
    videos.clear()
    broken = false
    sentSeq = null
    tailAt = null
    self = null
    return true
  }

  /** 新しいフレーム（base64）。最新の 1 枚だけを残す */
  fun offer(data: String, nowMs: Long) {
    if (!running) return
    counters.inc(RelayCount.PRODUCED)
    if (!RelayWire.isBase64(data)) {
      counters.inc(RelayCount.DROPPED_INVALID)
      return
    }
    // 動画で送っている間の画像は、切り替えの前に作られたもの
    if (videoCodec != null) return
    // 見ている人がいなければ覚えない（見始めたら、いまの画面を受け取る）
    if (!demand) {
      counters.inc(RelayCount.UNWATCHED)
      return
    }
    if (data.length > RelayLimits.MAX_FRAME_CHARS) {
      counters.inc(RelayCount.DROPPED_OVERSIZE)
      val last = oversizeAt
      if (last == null || nowMs - last >= RelayLimits.OVERSIZE_GAP_MS) {
        oversizeAt = nowMs
        port.onOversize()
      }
      return
    }
    if (latest != null) counters.inc(RelayCount.DROPPED_REPLACED)
    latest = data
    resending = false
    counters.inc(RelayCount.ENQUEUED)
  }

  /** 相手の「見ている・見ていない」（同じ通話のときだけ）。見始めた相手には、最新の 1 枚を送り直す */
  fun onWatch(session: String, generation: Long, peer: String, on: Boolean, nowMs: Long, codecs: List<String> = emptyList()) {
    val b = bound ?: return
    if (!running || session != b.session || generation != b.generation) return
    if (audience.note(peer, on, nowMs, codecs)) {
      needAnnounce = true
      if (videoCodec != null) port.onKeyWanted()
    }
  }

  /** 相手が問い合わせた（同じ通話のときだけ）。状態と最新の 1 枚をすぐ送り直す */
  fun onQuery(session: String, generation: Long) {
    val b = bound ?: return
    if (!running || session != b.session || generation != b.generation) return
    counters.inc(RelayCount.QUERY)
    needAnnounce = true
    if (videoCodec != null) port.onKeyWanted()
  }

  /** 相手がキーフレームを頼んだ（自分宛てで、動画で送っているときだけ） */
  fun onKey(request: KeyRequest) {
    val b = bound ?: return
    if (!running || request.session != b.session || request.generation != b.generation) return
    if (request.to != self || videoCodec == null) return
    port.onKeyWanted()
  }

  /** 取得側の符号化が使えなかった。この共有の間は使わない（次の step で、他の方式か画像にする） */
  fun onVideoFailed(codec: String) {
    if (running) failedCodecs.add(codec)
  }

  /** 取得側で符号化した 1 枚。受け取ったら、必ず onVideoDone か onVideoTooLarge を 1 回呼ぶ */
  fun offerVideo(frame: EncodedVideo) {
    if (!running) return
    if (frame.codec != videoCodec || !demand || paused) {
      dropped()
      return
    }
    if (broken && !frame.key) {
      dropped()
      port.onKeyWanted()
      return
    }
    if (!RelayWire.isBase64(frame.data)) {
      counters.inc(RelayCount.DROPPED_INVALID)
      dropped()
      return
    }
    if (frame.data.length > VideoRules.MAX_FRAME_CHARS) {
      counters.inc(RelayCount.VIDEO_DROPPED)
      broken = true
      port.onVideoTooLarge(frame.data.length)
      return
    }
    if (frame.key) broken = false
    videos.addLast(frame)
  }

  /** 上限で捨てられた動画（RelayInbox） */
  private fun onVideoLost(count: Int) {
    repeat(count) {
      counters.inc(RelayCount.VIDEO_DROPPED)
      port.onVideoDone(false)
    }
    broken = true
    port.onKeyWanted()
  }

  /** 受け取った動画を 1 枚送らない（後のフレームは、キーフレームまで送れない） */
  private fun dropped() {
    counters.inc(RelayCount.VIDEO_DROPPED)
    broken = true
    port.onVideoDone(false)
  }

  /** 送っている途中の動画と、まだ送っていない動画を捨てる */
  private fun dropVideo() {
    if (sending?.video != null) {
      sending = null
      dropped()
    }
    while (videos.isNotEmpty()) {
      videos.removeFirst()
      dropped()
    }
  }

  /** 一覧の人が変わった（入った・出た）。now は自分以外。状態と最新の 1 枚を送り直す */
  fun onMembers(now: Set<String>) {
    if (!running || now == members) return
    members = now
    audience.retain(now)
    counters.inc(RelayCount.MEMBER_ANNOUNCE)
    needAnnounce = true
  }

  /** 明示の停止（ユーザー・投稿の終わり・プロジェクションの停止など）。同じ通話なら off を 1 回送る */
  fun stop(code: String) {
    if (running) end(code)
  }

  /** 受信キューから取り出した分を、順に渡す（人の一覧 → 見ているか → 問い合わせ → 最新のフレーム）。null は何もしない */
  fun apply(batch: RelayInbox.Batch?, nowMs: Long) {
    if (batch == null) return
    batch.members?.let { onMembers(it) }
    batch.watches.forEach { onWatch(it.session, it.generation, it.peer, it.on, nowMs, it.codecs) }
    batch.query?.let { onQuery(it.first, it.second) }
    batch.keys.forEach { onKey(it) }
    batch.failedCodecs.forEach { onVideoFailed(it) }
    if (batch.droppedVideos > 0) onVideoLost(batch.droppedVideos)
    batch.videos.forEach { offerVideo(it) }
    batch.frame?.let { offer(it, nowMs) }
  }

  /**
   * 一歩進める。返り値は次に呼ぶまでのミリ秒。0 はすぐ、-1 は止まった（もう呼ばない）。
   */
  fun step(nowMs: Long): Long {
    if (!running) return -1
    val b = bound ?: return -1
    val read = port.binding()
    when (val v = RelayPolicy.classify(b, read)) {
      is Verdict.Ended -> {
        end(v.code)
        return -1
      }
      Verdict.Paused, Verdict.Unavailable -> {
        if (v == Verdict.Unavailable) counters.inc(RelayCount.BINDING_UNAVAILABLE)
        if (!paused) {
          paused = true
          counters.inc(RelayCount.PAUSED)
          dropVideo()
          tailAt = null
          if (sending != null) {
            counters.inc(RelayCount.DROPPED_PAUSED)
            sending = null
          }
        }
        return RelayLimits.PAUSED_POLL_MS
      }
      Verdict.Active -> {}
    }
    (read as? BindingRead.Call)?.let { call ->
      self = call.self
      call.others?.let { onMembers(it) }
    }
    if (paused) {
      // 同じ通話に戻った。状態と、最後の 1 枚を新しい番号で送り直す。相手の合図は忘れて送る
      paused = false
      needAnnounce = true
      audience.reset()
    }
    followAudience(nowMs)
    followVideo()
    if (needAnnounce) {
      needAnnounce = false
      sendState(b, nowMs)
      if (latest == null && sending == null) latest = lastData
    }
    if (nowMs - lastStateAt >= RelayLimits.HEARTBEAT_MS) sendState(b, nowMs)
    // 動画が止まったら、最後の番号をすぐ伝える（最後の 1 枚が欠けた相手が、取り直せる）
    tailAt?.let {
      if (nowMs >= it) {
        tailAt = null
        sendState(b, nowMs)
      }
    }

    sending?.let {
      if (it.video == null && nowMs - it.startedAt > RelayLimits.EXPIRY_MS) {
        counters.inc(RelayCount.DROPPED_EXPIRED)
        abandon(nowMs)
      }
    }
    if (sending == null && latest == null && lastData != null && nowMs - lastFrameAt >= resendAfter()) {
      latest = lastData
      resending = true
      counters.inc(RelayCount.KEEPALIVE)
    }
    if (sending == null && videos.isNotEmpty()) {
      val v = videos.removeFirst()
      val chunks = (v.data.length + VideoRules.CHUNK_CHARS - 1) / VideoRules.CHUNK_CHARS
      sending = Sending(ids.next(), v.data, chunks, nowMs, VideoHead(videoSeq.get() + 1, v))
    }
    if (sending == null) {
      val l = latest
      if (l != null && nowMs >= nextFrameAt) {
        latest = null
        settling = !resending
        resending = false
        val chunks = (l.length + RelayLimits.CHUNK_CHARS - 1) / RelayLimits.CHUNK_CHARS
        sending = Sending(ids.next(), l, chunks, nowMs)
        lastData = l
      }
    }

    val s = sending ?: return idleDelay(nowMs)
    val video = s.video
    val retry = if (video == null) RelayLimits.RETRY_MS else RelayLimits.VIDEO_RETRY_MS
    // 送信待ちが読めない・多いときは送らない（まとめて吐き出さない。古くなった途中の画像は期限で捨てる）
    val queued = port.queuedBytes()
    if (queued == null) {
      counters.inc(RelayCount.QUEUE_UNKNOWN)
      return retry
    }
    if (queued > RelayLimits.QUEUE_LIMIT_BYTES) {
      counters.inc(RelayCount.QUEUE_WAIT)
      return retry
    }
    val r = if (video == null) {
      port.emit(b, config.names.frame, RelayWire.chunkJson(s.frameId, s.next, s.chunks, s.data))
    } else {
      port.emit(b, ScreenEvents.VIDEO, RelayWire.videoJson(s.frameId, video.seq, video.frame, s.next, s.chunks))
    }
    if (!r.ok) {
      // 途中のフレームは捨てる（かけらを後から送り直さない）
      counters.inc(RelayCount.EMIT_REFUSED)
      if (video == null) {
        counters.inc(RelayCount.DROPPED_REFUSED)
        abandon(nowMs)
      } else {
        sending = null
        dropped()
        port.onKeyWanted()
      }
      return RelayLimits.RETRY_MS
    }
    counters.inc(RelayCount.SENT_CHUNKS)
    counters.add(RelayCount.SENT_CHARS, min(s.data.length - s.next * chunkChars(s), chunkChars(s)))
    s.next++
    if (s.next >= s.chunks) {
      sending = null
      lastFrameAt = nowMs
      if (video == null) {
        cuts = 0
        nextFrameAt = nowMs + RelayPacing.intervalMs(fps, s.chunks, s.data.length)
        counters.inc(RelayCount.SENT_FRAMES)
      } else {
        videoSeq.set(video.seq)
        sentSeq = video.seq
        tailAt = nowMs + VideoRules.TAIL_MS
        counters.inc(RelayCount.VIDEO_FRAMES)
        port.onVideoDone(true)
      }
    }
    return 0L
  }

  private fun chunkChars(s: Sending): Int = if (s.video == null) RelayLimits.CHUNK_CHARS else VideoRules.CHUNK_CHARS

  /** 他の参加者の全員が復号できる方式に合わせる。1 人でも伝えていなければ画像 */
  private fun followVideo() {
    val want = audience.videoCodec(members, codecs().filter { it !in failedCodecs })
    if (want == videoCodec) return
    videoCodec = want
    dropVideo()
    // 切り替えの前の画像は送らない（取得側の新しい 1 枚から始める）
    sending = null
    latest = null
    lastData = null
    settling = false
    cuts = 0
    sentSeq = null
    tailAt = null
    broken = want != null
    needAnnounce = true
    port.onVideoMode(want)
  }

  /** 送りかけの画像を捨てる。短い間隔で再送する（続けて 3 回まで） */
  private fun abandon(nowMs: Long) {
    sending = null
    lastFrameAt = nowMs
    settling = ++cuts <= RelayLimits.MAX_CUT_RESENDS
  }

  /** 見ている人がいるかを決め直す */
  private fun followAudience(nowMs: Long) {
    val wanted = audience.wanted(members, nowMs)
    if (wanted == demand) return
    demand = wanted
    // 止めている間に画面は変わるので、覚えている画像は捨てる
    dropVideo()
    latest = null
    lastData = null
    sending = null
    port.onDemand(wanted)
    if (wanted && videoCodec != null) port.onKeyWanted()
  }

  private fun resendAfter(): Long = when {
    !audience.supported(members) -> RelayLimits.KEEPALIVE_MS
    settling -> RelayLimits.SETTLE_MS
    else -> RelayLimits.STATIC_MS
  }

  private fun idleDelay(nowMs: Long): Long {
    var d = RelayLimits.HEARTBEAT_MS - (nowMs - lastStateAt)
    if (lastData != null) d = min(d, resendAfter() - (nowMs - lastFrameAt))
    if (latest != null) d = min(d, nextFrameAt - nowMs)
    tailAt?.let { d = min(d, it - nowMs) }
    return d.coerceIn(RelayLimits.RETRY_MS, RelayLimits.HEARTBEAT_MS)
  }

  private fun sendState(b: RelayBinding, nowMs: Long) {
    lastStateAt = nowMs
    val vq = sentSeq
    val state = if (vq == null) config.onStateJson else config.onStateJson.dropLast(1) + ",\"vq\":$vq}"
    val r = port.emit(b, config.names.state, state)
    if (r.ok) counters.inc(RelayCount.STATE_SENT) else counters.inc(RelayCount.EMIT_REFUSED)
  }

  private fun end(code: String) {
    val b = bound
    running = false
    bound = null
    if (b != null) {
      // 読めた同じ通話で、まだ一覧にいるときだけ off を送る（読めないときは送らない）
      val now = RelayPolicy.callOf(port.binding())
      if (now != null && now.session == b.session && now.generation == b.generation && now.listed) {
        port.emit(b, config.names.state, RelayConfig.OFF_STATE_JSON)
      }
    }
    sending = null
    videos.clear()
    latest = null
    lastData = null
    port.onEnded(code)
  }
}
