package dev.disnans.notifier

import android.app.ActivityManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat

/**
 * 通知を画面に出す（常駐サービスの WebSocket と、pinohub 経由の push の、どちらから来ても同じ）。
 * 表示するのは、いつもこのアプリ（pinohub は通知を出さない）。
 */
internal object NotifyShow {
  /** 通知を押したときの、アプリを開く Intent */
  fun openAppIntent(context: Context, requestCode: Int): PendingIntent {
    val intent = (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      if (requestCode != 0) {
        putExtra(NotifyService.EXTRA_OPEN, true)
      }
    }
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  /** アクティビティが画面に出ているか（このプロセスが、受信のためだけに起きているときは違う） */
  fun isAppInForeground(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  /**
   * 通知を出す。出さないとき（アプリが前面・既読・表示済み）は、その理由をログに残して false。
   * [account] は、既読の位置と通知のタグに使う（[NotifyPolicy.accountKey]）。[via] はログ用（`ws` か `push`）。
   */
  fun show(context: Context, n: DisnansPush.Notify, account: String, via: String): Boolean {
    val logId = n.messageId ?: if (n.sample) "sample" else "-"
    // アプリが前面にあるときは、アプリ内の表示に任せる（サンプルは確認用なので必ず出す）
    if (!n.sample && isAppInForeground()) {
      DiagLog.i("[notify] 受信($via) $logId: アプリが前面なので通知しません")
      return false
    }
    val prefs = Prefs(context)
    // 既読のメッセージ、接続が切れていた間の再送や二重に届いたもの（ws と push の両方など）は、出さない
    if (!NotifyPolicy.shouldShow(n.messageId, prefs.lastRead(account), prefs.shownMessages)) {
      DiagLog.i("[notify] 受信($via) $logId: 既読か表示済みなので通知しません")
      return false
    }
    if (n.messageId != null) prefs.shownMessages = prefs.shownMessages + n.messageId
    val id = (n.messageId ?: "sample-${System.currentTimeMillis()}").hashCode()
    // タグにアカウントとメッセージ ID を入れる（再起動のあとでも、この通知だけを既読で取り下げられるように）
    val tag = n.messageId?.let { NotifyPolicy.messageTag(account, it) }

    NotifyService.createChannels(context)
    val notification = NotificationCompat.Builder(context, NotifyService.CHANNEL_MESSAGES)
      .setSmallIcon(R.drawable.disnans_notification)
      .setContentTitle(n.title)
      .setContentText(n.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(n.body))
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(openAppIntent(context, id))
      .build()
    return try {
      val nm = context.getSystemService(NotificationManager::class.java)
      nm.notify(tag, id, notification)
      DiagLog.i("[notify] 受信($via) $logId: 通知を表示しました（許可=${nm.areNotificationsEnabled()}）")
      true
    } catch (ex: SecurityException) {
      // 通知が許可されていない
      DiagLog.w("[notify] received($via) $logId: could not show the notification", ex, includeErrorMessage = true)
      false
    }
  }
}
