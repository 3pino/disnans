package dev.disnans.screen

/** 相手 1 人の「見ている・見ていない」（screen.watch）。codecs are what the peer can decode */
data class ViewerSignal(val session: String, val generation: Long, val peer: String, val on: Boolean, val codecs: List<String> = emptyList())

/** キーフレームの頼み（screen.key）。to は頼まれた共有者の peer */
data class KeyRequest(val session: String, val generation: Long, val to: String)

/**
 * 中継への受信キュー（純粋）。受け取ったものは、上限のある形で持つ。
 * フレームは最新の 1 枚だけ。通話の出来事（人の一覧・問い合わせ）は、合わせて 1 つずつ。見ているかの合図は、相手ごとに最新の値。
 * 実行を起こすのは、起きていないときの 1 回だけ（未処理の実行が積み上がらない）。閉じたら、未処理分を捨てて以後は受けない。
 * 符号化した動画は順に持つ（取得側は前の分が送られるまで次を作らないので、ほとんど 1 枚）。
 */
class RelayInbox {
  /** 1 回の実行で、まとめて取り出したもの */
  class Batch(
    val frame: String?,
    val members: Set<String>?,
    val query: Pair<String, Long>?,
    val watches: List<ViewerSignal> = emptyList(),
    val videos: List<EncodedVideo> = emptyList(),
    /** 上限を超えて捨てた動画の枚数 */
    val droppedVideos: Int = 0,
    val failedCodecs: List<String> = emptyList(),
    val keys: List<KeyRequest> = emptyList(),
  )

  private val lock = Any()
  private var closed = false
  private var scheduled = false
  private var frame: String? = null
  private var members: Set<String>? = null
  private var query: Pair<String, Long>? = null
  /** 相手ごとの最新の合図と、取り出すまでの間に「見ている」があったか */
  private val watches = LinkedHashMap<String, Pair<ViewerSignal, Boolean>>()
  private var replacedFrames = 0L
  private val videos = ArrayDeque<EncodedVideo>()
  private var droppedVideos = 0
  private val failedCodecs = LinkedHashSet<String>()
  private val keys = LinkedHashSet<KeyRequest>()

  /** 押し出された（まだ送られていない）フレームの数 */
  val replaced: Long get() = synchronized(lock) { replacedFrames }

  /** true は「実行を起こしてほしい」（まだ起こしていないときだけ） */
  fun offerFrame(data: String): Boolean = synchronized(lock) {
    if (closed) return false
    if (frame != null) replacedFrames++
    frame = data
    wakeLocked()
  }

  fun offerMembers(now: Set<String>): Boolean = synchronized(lock) {
    if (closed) return false
    members = now
    wakeLocked()
  }

  fun offerQuery(session: String, generation: Long): Boolean = synchronized(lock) {
    if (closed) return false
    query = Pair(session, generation)
    wakeLocked()
  }

  fun offerWatch(signal: ViewerSignal): Boolean = synchronized(lock) {
    if (closed) return false
    val sawOn = signal.on || watches[signal.peer]?.second == true
    if (signal.peer !in watches && watches.size >= MAX_WATCHERS) watches.remove(watches.keys.first())
    watches[signal.peer] = Pair(signal, sawOn)
    wakeLocked()
  }

  fun offerVideo(video: EncodedVideo): Boolean = synchronized(lock) {
    if (closed) return false
    if (videos.size >= MAX_VIDEOS) {
      videos.removeFirst()
      droppedVideos++
    }
    videos.addLast(video)
    wakeLocked()
  }

  /** 取得側の符号化が使えなかった */
  fun offerVideoFailed(codec: String): Boolean = synchronized(lock) {
    if (closed) return false
    failedCodecs.add(codec)
    wakeLocked()
  }

  fun offerKey(request: KeyRequest): Boolean = synchronized(lock) {
    if (closed) return false
    if (keys.size >= MAX_WATCHERS) keys.remove(keys.first())
    keys.add(request)
    wakeLocked()
  }

  private fun wakeLocked(): Boolean {
    if (scheduled) return false
    scheduled = true
    return true
  }

  /** 実行の側が呼ぶ。未処理分を取り出し、次の受け付けは改めて起こせるようにする */
  fun take(): Batch? = synchronized(lock) {
    scheduled = false
    if (closed) {
      clearLocked()
      return null
    }
    // 「見ている」の直後に「見ていない」が来ても、見ていたことは伝える（止めるまでの時間を数えるため）
    val signals = watches.values.flatMap { (last, sawOn) -> if (sawOn && !last.on) listOf(last.copy(on = true), last) else listOf(last) }
    val b = Batch(frame, members, query, signals, videos.toList(), droppedVideos, failedCodecs.toList(), keys.toList())
    clearLocked()
    val empty = b.frame == null && b.members == null && b.query == null && b.watches.isEmpty() &&
      b.videos.isEmpty() && b.droppedVideos == 0 && b.failedCodecs.isEmpty() && b.keys.isEmpty()
    if (empty) null else b
  }

  private fun clearLocked() {
    frame = null
    members = null
    query = null
    watches.clear()
    videos.clear()
    droppedVideos = 0
    failedCodecs.clear()
    keys.clear()
  }

  /** 受け付けを止める。未処理分は捨てる（以後の受け付けは無視する） */
  fun close() = synchronized(lock) {
    closed = true
    clearLocked()
  }

  /** 閉じた後は off の通知だけを許す。実行中の一歩も、送信の直前にこの門を通る。 */
  fun mayEmit(isOffState: Boolean): Boolean = synchronized(lock) { !closed || isOffState }

  val isClosed: Boolean get() = synchronized(lock) { closed }

  private companion object {
    const val MAX_WATCHERS = 64
    const val MAX_VIDEOS = 4
  }
}

/**
 * 始めるかどうかの門（純粋）。始める処理は、取り消されていなければ一度だけ走る。
 * 取り消し（時間切れ・止める）のあとは、始めない。始めたあとの取り消しは、止める必要がある（戻り値で返す）。
 */
class ActivationGate {
  private val lock = Any()
  private var abandoned = false
  private var activated = false

  /** 取り消されていなければ start を一度だけ走らせる。start が true を返したら、始まったと記録する */
  fun activate(start: () -> Boolean): Boolean = synchronized(lock) {
    if (abandoned || activated) return false
    val ok = start()
    if (ok) activated = true
    ok
  }

  /** 取り消す。戻り値は「もう始まっていた」（止める必要がある） */
  fun abandon(): Boolean = synchronized(lock) {
    abandoned = true
    activated
  }

  val isActivated: Boolean get() = synchronized(lock) { activated }
}
