package dev.disnans.screen

import android.content.Context
import android.os.SystemClock
import dev.disnans.notifier.DiagLog
import dev.disnans.notifier.NativeCallEvent
import dev.disnans.notifier.NativeCallHost
import dev.disnans.notifier.NativeCallPhase
import dev.disnans.notifier.NativeCallSnapshot
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/** 中継が取得側に頼む動画のこと（中継の実行のスレッドから呼ばれる） */
interface VideoCapture {
  /** codec の動画を作る（null は画像） */
  fun videoMode(codec: String?)
  fun videoKey()
  /** 受け取った 1 枚を手放した（sent は送り切った） */
  fun videoDone(sent: Boolean)
  fun videoTooLarge(chars: Int)
  /** 見る人がいなくなった */
  fun videoIdle()
}

/**
 * 通話（NativeCallHost）と、中継の本体（ShareRelay）をつなぐアダプタ。Android の実物はここだけ。
 * 受信キューは RelayInbox（上限つき）。すべての送信と状態の変更は、ひとつの実行（disnans-screen-relay）で行う。
 * 画面取得のスレッドや、画面の描画のスレッドからは、送らない（受信キューに置くだけ）。
 * 通話の状態は読むだけ。通話を始める・止める・マイクに触ることはしない。
 */
class ShareRelayHost(
  appContext: Context,
  config: RelayConfig,
  fps: Int,
  private val oversizeSink: () -> Unit,
  private val endedSink: (String) -> Unit,
  private val demandSink: (Boolean) -> Unit = {},
  private val video: VideoCapture? = null,
) : RelayPort {
  private val app = appContext.applicationContext
  private val exec = Executors.newSingleThreadScheduledExecutor { r ->
    Thread(r, "disnans-screen-relay").apply { isDaemon = true }
  }
  private val relay = ShareRelay(config, fps, this, ids, { if (video == null) emptyList() else ScreenEncoders.codecs }, videoSeq)
  private val inbox = RelayInbox()
  private val queryName = config.names.query
  private val stateName = config.names.state
  private val previewSuppressed = AtomicLong(0)
  private val ended = AtomicBoolean(false)
  private val stopping = AtomicBoolean(false)
  private val activation = ActivationGate()
  private val lock = Any()
  // 以下は lock で守る
  private var removeListener: (() -> Unit)? = null
  @Volatile private var wake: ScheduledFuture<*>? = null
  @Volatile private var logTask: ScheduledFuture<*>? = null

  companion object {
    private const val START_WAIT_MS = 2000L
    private const val LOG_EVERY_SEC = 5L

    /** プロセス全体で 1 つ。画面取得をまたいでも f が戻らないように、時計の値から始める */
    private val ids: FrameIdSource = FrameIdAllocator(System.currentTimeMillis(), System::currentTimeMillis)
    /** 送った動画の番号（プロセス全体で 1 つ。受け手は、飛んだ番号を欠けたと読む） */
    private val videoSeq = AtomicLong(-1)

    /** 自分以外の参加者 */
    fun others(s: NativeCallSnapshot): Set<String> = s.members.map { it.peer }.filter { it != s.peer }.toSet()

    /**
     * 通話の読み取り（読むだけ）。読めなかったら Unavailable（通話が終わったとは決めない）。
     * session が無いときだけ、通話が無いと確認したこと（NoCall）になる。
     */
    fun readBinding(context: Context): BindingRead {
      val s = NativeCallHost.snapshot(context.applicationContext) ?: return BindingRead.Unavailable
      val session = s.session ?: return BindingRead.NoCall
      return BindingRead.Call(
        RelayBinding(
          session = session,
          generation = s.generation,
          joined = s.phase == NativeCallPhase.JOINED,
          listed = s.listed,
          wanted = s.wanted,
        ),
        others(s),
        s.peer,
      )
    }
  }

  /**
   * 中継を始める（許可のあとに、通話を確認してから呼ぶ）。返り値 false は始まらなかった（後始末は済んでいる）。
   * 時間切れのあとで、遅れて始まることはない（始まる前に、取り消しを確認する）。
   */
  fun begin(b: RelayBinding): Boolean {
    val f: Future<Boolean> = exec.submit(Callable { activate(b) })
    val ok = try {
      f.get(START_WAIT_MS, TimeUnit.MILLISECONDS)
    } catch (_: Exception) {
      false
    }
    if (!ok) {
      // 取り消す。すでに始まっていたら、下の stop で止める
      activation.abandon()
      f.cancel(false)
      stop("begin_failed")
    }
    return ok
  }

  /** 実行の中。読み取りのあとで、取り消されていないことを確認してから始める */
  private fun activate(b: RelayBinding): Boolean {
    val members = membersNow()
    val started = activation.activate {
      if (ended.get() || !relay.start(b, SystemClock.elapsedRealtime(), members)) return@activate false
      synchronized(lock) { removeListener = NativeCallHost.addListener { ev -> onEvent(ev) } }
      true
    }
    if (!started) return false
    scheduleLog()
    schedule(0L)
    DiagLog.i("[screen-relay] 開始")
    return true
  }

  /** 撮ったフレームの送信先（受信キューに置くだけ。上限は受信キューが守る） */
  fun sink(): (CapturedFrame) -> Unit = { f -> offer(f) }

  fun offer(frame: CapturedFrame) {
    if (ended.get()) return
    if (inbox.offerFrame(frame.data)) submitDrain()
  }

  /** 取得側で符号化した動画 */
  fun videoSink(): (EncodedVideo) -> Unit = { v -> if (!ended.get() && inbox.offerVideo(v)) submitDrain() }

  fun videoFailedSink(): (String) -> Unit = { codec -> if (!ended.get() && inbox.offerVideoFailed(codec)) submitDrain() }

  /** 途中の画像を JS へ渡さなかった数（ログ用） */
  fun notePreviewSuppressed() {
    previewSuppressed.incrementAndGet()
  }

  /**
   * 止める。受信キューは、ここで閉じる（未処理のフレームは捨てる。実行が忙しくても、以後は送らない）。
   * 送信側の終了は、実行の中で行う（off を送ってから）。
   */
  fun stop(code: String) {
    if (ended.get() || !stopping.compareAndSet(false, true)) return
    activation.abandon()
    inbox.close()
    synchronized(lock) {
      removeListener?.invoke()
      removeListener = null
    }
    try {
      exec.execute {
        relay.stop(code)
        finish(code)
      }
    } catch (_: RejectedExecutionException) {
      finish(code)
    }
  }

  private fun membersNow(): Set<String> = NativeCallHost.snapshot(app)?.let { others(it) } ?: emptySet()

  /** 通話の出来事（ループバックのスレッド）。受信キューに置くだけ（1 つずつ。実行を起こすのは起きていないときだけ） */
  private fun onEvent(ev: NativeCallEvent) {
    if (ended.get()) return
    when (ev) {
      is NativeCallEvent.State -> {
        if (inbox.offerMembers(others(ev.snapshot))) submitDrain()
      }
      is NativeCallEvent.Relay -> {
        val r = ev.relay
        val q = queryName
        if (q != null && r.name == q && inbox.offerQuery(r.session, r.generation)) submitDrain()
        if (r.name == ScreenEvents.WATCH) {
          val on = r.payload.get("on")?.takeIf { it.isBoolean }?.booleanValue() ?: return
          val codecs = r.payload.get("codecs")?.takeIf { it.isArray }?.mapNotNull { it.textValue() }.orEmpty()
            .filter { it in VideoRules.CODECS }
          if (inbox.offerWatch(ViewerSignal(r.session, r.generation, r.peer, on, codecs))) submitDrain()
        }
        if (r.name == ScreenEvents.KEY) {
          val to = r.payload.get("to")?.textValue() ?: return
          if (inbox.offerKey(KeyRequest(r.session, r.generation, to))) submitDrain()
        }
      }
    }
  }

  private fun submitDrain() {
    try {
      exec.execute { drain() }
    } catch (_: RejectedExecutionException) {
      // 止まった後
    }
  }

  /** 実行の中。受信キューから取り出して、順に渡す（フレームは最新の 1 枚だけ） */
  private fun drain() {
    if (ended.get()) return
    relay.apply(inbox.take(), SystemClock.elapsedRealtime())
    schedule(0L)
  }

  private fun schedule(delayMs: Long) {
    if (ended.get()) return
    wake?.cancel(false)
    wake = exec.schedule(Runnable { runStep() }, delayMs, TimeUnit.MILLISECONDS)
  }

  private fun runStep() {
    if (ended.get()) return
    val d = relay.step(SystemClock.elapsedRealtime())
    if (d >= 0) schedule(d)
  }

  private fun scheduleLog() {
    logTask = exec.scheduleAtFixedRate(Runnable {
      if (!ended.get()) {
        DiagLog.i("[screen-relay] 数: ${relay.counters.line()} preview_suppressed=${previewSuppressed.get()} 押し出し=${inbox.replaced}")
      }
    }, LOG_EVERY_SEC, LOG_EVERY_SEC, TimeUnit.SECONDS)
  }

  /** 終わり（一度だけ）。実行を止め、終わりを通知する */
  private fun finish(code: String) {
    if (!ended.compareAndSet(false, true)) return
    stopping.set(true)
    inbox.close()
    synchronized(lock) {
      removeListener?.invoke()
      removeListener = null
    }
    wake?.cancel(false)
    logTask?.cancel(false)
    if (activation.isActivated) DiagLog.i("[screen-relay] 停止: $code ${relay.counters.line()} preview_suppressed=${previewSuppressed.get()}")
    exec.shutdown()
    endedSink(code)
  }

  // ---- RelayPort（実行の中から呼ばれる） ----

  override fun binding(): BindingRead = readBinding(app)

  override fun emit(b: RelayBinding, name: String, payloadJson: String): RelayEmit {
    if (!inbox.mayEmit(name == stateName && payloadJson == RelayConfig.OFF_STATE_JSON)) return RelayEmit(false, "stopped")
    val o = NativeCallHost.emitScoped(app, b.session, b.generation, name, payloadJson)
    return RelayEmit(o.ok, o.code)
  }

  /**
   * 送信待ちのバイト（通話の読み取りのたびに、ソケットの今の値を取る）。
   * 読めないとき（null）は、送らずに待つ。0 とは扱わない。
   */
  override fun queuedBytes(): Long? = NativeCallHost.snapshot(app)?.bufferedBytes

  override fun onOversize() {
    oversizeSink()
  }

  override fun onDemand(wanted: Boolean) {
    DiagLog.i(if (wanted) "[screen-relay] 見る人がいるので送る" else "[screen-relay] 見る人がいないので送らない")
    demandSink(wanted)
    if (!wanted) video?.videoIdle()
  }

  override fun onVideoMode(codec: String?) {
    DiagLog.i(if (codec != null) "[screen-relay] $codec の動画で送る" else "[screen-relay] 画像で送る")
    video?.videoMode(codec)
  }

  override fun onKeyWanted() {
    video?.videoKey()
  }

  override fun onVideoDone(sent: Boolean) {
    video?.videoDone(sent)
  }

  override fun onVideoTooLarge(chars: Int) {
    video?.videoTooLarge(chars)
  }

  override fun onEnded(code: String) {
    finish(code)
  }
}
