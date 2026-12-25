package dev.disnans.notifier

import android.content.Context
import dev.threepino.pinohub.PinohubHandler
import dev.threepino.pinohub.PinohubLink
import dev.threepino.pinohub.Push
import dev.threepino.pinohub.Server

/** 常駐サービスを要らなくするか（pinohub がいま、サーバーにつながっているか） */
internal fun PushRoute.viaPinohub(context: Context): Boolean {
  val s = PinohubLink.server(context)
  return viaPinohub(s.installed, s.denied, s.url, s.state)
}

/**
 * pinohub が渡すサーバーからのメッセージを受け取る（マニフェストの `dev.threepino.pinohub.handler` が、この名前）。
 * アプリが動いていなくても、受信のためにプロセスが起こされて呼ばれる。通知はこのアプリが出す。
 */
class DisnansPushHandler : PinohubHandler {
  override fun onPush(context: Context, push: Push) {
    if (push.app != "disnans") return
    DiagLog.init(context)
    when (val m = DisnansPush.parse(push.data.toString())) {
      is DisnansPush.Notify -> {
        val server = PinohubLink.server(context)
        val base = PushRoute.base(Prefs(context).serverUrl, server.url)
        val account = if (base == null) NotifyPolicy.UNKNOWN_ACCOUNT else NotifyPolicy.accountKey(base, m.userId)
        NotifyShow.show(context, m, account, "push")
      }
      is DisnansPush.Read -> {
        val server = PinohubLink.server(context)
        val base = PushRoute.base(Prefs(context).serverUrl, server.url) ?: return
        val key = NotifyPolicy.accountKey(base, m.userId)
        // 位置を進め、そこまで読んだ通知を取り下げる（位置は進むだけ）
        val sync = ReadSync(
          SyncOwner(),
          ReadMarkerSource { _, _ -> {} },
          PrefsMarkers(Prefs(context)),
          AndroidNotes(context),
          { it() },
          { DiagLog.i("[notify] $it") },
        )
        sync.applyMarker(key, m.lastReadId)
      }
      DisnansPush.Unknown -> DiagLog.i("[notify] push: 知らない形のメッセージです")
    }
  }

  override fun onServerChanged(context: Context, server: Server) {
    DiagLog.init(context)
    PushRoute.apply(context)
  }
}

/** 通知を、pinohub 経由にするか、常駐サービスにするかを決めて、そのとおりにする */
internal fun PushRoute.apply(context: Context) {
  val prefs = Prefs(context)
  if (!prefs.enabled || prefs.serverUrl.isNullOrEmpty()) return
  if (viaPinohub(context)) {
    DiagLog.i(DiagLog.numbered("[notify] pinohub delivers notifications (the background service stops)"))
    NotifyService.stop(context)
  } else {
    try {
      NotifyService.start(context)
    } catch (ex: Exception) {
      DiagLog.w("[notify] could not start the background service", ex, includeErrorMessage = true)
    }
  }
}
