package dev.disnans.screen

import android.content.Context
import android.os.SystemClock
import dev.disnans.notifier.DiagLog
import dev.disnans.notifier.NativeCallEvent
import dev.disnans.notifier.NativeCallHost
import dev.disnans.notifier.NativeCallPhase
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * 他の人の共有を「見ている・見ていない」と伝える（[ViewerWatch] と通話をつなぐ）。
 * 画面が消えている・アプリが裏のときは JS が止まるので、ネイティブが「見ていない」を送り続ける。
 * プロセスで 1 つ（Activity が消えても、通話が続く間は送る）。通話の状態は読むだけ。
 */
object ViewerWatchHost {
  private val exec by lazy {
    Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "disnans-screen-watch").apply { isDaemon = true } }
  }
  private var app: Context? = null

  // 以下は exec のスレッドで触る
  private val watch = ViewerWatch()
  private var session: String? = null
  private var wake: ScheduledFuture<*>? = null
  private var logged: Boolean? = null

  @Synchronized
  fun install(context: Context) {
    if (app != null) return
    app = context.applicationContext
    NativeCallHost.addListener { ev -> exec.execute { onEvent(ev) } }
  }

  /** 画面（JS）が他の人の映像を表示しているか。codecs are what the page can decode (a new page starts with none) */
  fun show(shown: Boolean, codecs: List<String> = emptyList()) = exec.execute {
    watch.shown = shown
    watch.codecs = codecs
    pump()
  }

  /** アプリの画面が表示されているか（小窓を含む） */
  fun visible(visible: Boolean) = exec.execute {
    watch.visible = visible
    pump()
  }

  private fun onEvent(ev: NativeCallEvent) {
    when (ev) {
      is NativeCallEvent.State -> {
        follow(ev.snapshot.session)
        watch.members(ShareRelayHost.others(ev.snapshot))
      }
      is NativeCallEvent.Relay -> {
        val r = ev.relay
        if (r.name != ScreenEvents.STATE && r.name != ScreenEvents.FRAME && r.name != ScreenEvents.VIDEO) return
        follow(r.session)
        val on = r.name != ScreenEvents.STATE || r.payload.get("on")?.asBoolean() == true
        watch.sharing(r.peer, on, SystemClock.elapsedRealtime())
      }
    }
    pump()
  }

  /** 別の通話の共有者は持ち越さない */
  private fun follow(now: String?) {
    if (now == session) return
    session = now
    watch.reset()
    logged = null
  }

  private fun pump() {
    val context = app ?: return
    val on = watch.due(SystemClock.elapsedRealtime())
    if (on != null) send(context, on)
    wake?.cancel(false)
    wake = if (watch.hasSharers) {
      exec.schedule(Runnable { pump() }, watch.nextDelay(SystemClock.elapsedRealtime()), TimeUnit.MILLISECONDS)
    } else {
      null
    }
  }

  private fun send(context: Context, on: Boolean) {
    val s = NativeCallHost.snapshot(context) ?: return
    val id = s.session ?: return
    if (id != session || s.phase != NativeCallPhase.JOINED || !s.listed) return
    if (logged != on) {
      logged = on
      DiagLog.i(if (on) "[screen-watch] 見ている" else "[screen-watch] 見ていない")
    }
    NativeCallHost.emitScoped(context, id, s.generation, ScreenEvents.WATCH, watch.payload(on))
  }
}
