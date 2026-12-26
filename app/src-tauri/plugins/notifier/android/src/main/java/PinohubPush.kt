package dev.disnans.notifier

import android.app.NotificationManager
import android.content.Context
import dev.threepino.pinohub.PinohubHandler
import dev.threepino.pinohub.PinohubLink
import dev.threepino.pinohub.Push

/** いま、通知が届くかどうか。Pinohub に尋ねるので、メインのスレッドで呼ばない */
internal fun PushRoute.delivery(context: Context): Delivery {
  val s = PinohubLink.server(context)
  return delivery(s.installed, s.denied, s.url, s.state, s.error)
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
        val base = PushRoute.base(PinohubLink.server(context).url)
        val account = if (base == null) NotifyPolicy.UNKNOWN_ACCOUNT else NotifyPolicy.accountKey(base, m.userId)
        NotifyShow.show(context, m, account)
      }
      is DisnansPush.Read -> {
        val base = PushRoute.base(PinohubLink.server(context).url) ?: return
        val key = NotifyPolicy.accountKey(base, m.userId)
        val count = applyReadMarker(key, m.lastReadId, PrefsMarkers(Prefs(context)), AndroidNotes(context))
        if (count > 0) DiagLog.i("[notify] read-sync cancelled count=$count")
      }
      DisnansPush.Unknown -> DiagLog.i("[notify] push: 知らない形のメッセージです")
    }
  }
}

/** 既読の位置の保存（Prefs）を、インターフェースへ */
private class PrefsMarkers(private val prefs: Prefs) : MarkerStore {
  override fun lastRead(account: String): String? = prefs.lastRead(account)
  override fun setLastRead(account: String, messageId: String) = prefs.setLastRead(account, messageId)
}

/** 表示中の通知（NotificationManager）を、インターフェースへ。取得できなければ何もない扱い */
private class AndroidNotes(context: Context) : NoteStore {
  private val nm = context.getSystemService(NotificationManager::class.java)
  override fun active(): List<NotifyPolicy.ActiveNote> = try {
    nm.activeNotifications.map { NotifyPolicy.ActiveNote(it.tag, it.id) }
  } catch (ex: SecurityException) {
    emptyList()
  }
  override fun cancel(tag: String?, id: Int) {
    try {
      nm.cancel(tag, id)
    } catch (ex: SecurityException) {
      DiagLog.w("[notify] 通知を取り下げられませんでした")
    }
  }
}
