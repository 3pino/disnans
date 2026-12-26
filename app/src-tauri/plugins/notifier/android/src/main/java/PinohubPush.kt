package dev.disnans.notifier

import android.app.NotificationManager
import android.content.Context
import android.os.SystemClock
import dev.threepino.pinohub.PinohubHandler
import dev.threepino.pinohub.PinohubLink
import dev.threepino.pinohub.Push
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException

private const val PROBE_TIMEOUT_SECONDS = 5L
/** 状態は数秒おきに読まれるので、別のサーバーかの確認は、この間はやり直さない */
private const val PROBE_KEEP_MS = 60_000L

private class Probed(val pair: Pair<String?, String>, val other: Boolean, val at: Long)

@Volatile private var probed: Probed? = null

/** いま、通知が届くかどうか。接続先の確認で通信することがあるので、メインのスレッドで呼ばない */
internal fun PushRoute.delivery(context: Context): Delivery {
  val s = PinohubLink.server(context)
  return delivery(s.installed, s.denied, s.url, s.state) { otherServer(Prefs(context).serverUrl, s.url) }
}

private fun otherServer(appServer: String?, pinohubUrl: String): Boolean {
  val pair = appServer to pinohubUrl
  val now = SystemClock.elapsedRealtime()
  probed?.takeIf { it.pair == pair && now - it.at < PROBE_KEEP_MS }?.let { return it.other }
  val client = ServerLink.httpClient(PROBE_TIMEOUT_SECONDS)
  val other = PushRoute.isOtherServer(appServer, pinohubUrl) { fetch(client, it) }
  probed = Probed(pair, other, now)
  return other
}

private fun fetch(client: OkHttpClient, url: String): PushRoute.Reply? = try {
  client.newCall(Request.Builder().url(url).build()).execute().use { PushRoute.Reply(it.code, it.body?.string().orEmpty()) }
} catch (ex: IOException) {
  null
} catch (ex: IllegalArgumentException) {
  null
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
        NotifyShow.show(context, m, account)
      }
      is DisnansPush.Read -> {
        val server = PinohubLink.server(context)
        val base = PushRoute.base(Prefs(context).serverUrl, server.url) ?: return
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
