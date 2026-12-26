package dev.disnans.notifier

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/**
 * pinohub が渡した通知を画面に出す。表示するのは、いつもこのアプリ（pinohub は通知を出さない）。
 */
internal object NotifyShow {
  private const val CHANNEL_MESSAGES = "messages"

  /** 以前の版の、通知用の常駐サービスのチャンネルと、「アプリを開いてください」の通知の ID */
  private const val OLD_CHANNEL_CONNECTION = "connection"
  private const val OLD_ASK_OPEN_ID = 3

  /** 通知を開いたときにアプリへ渡す値 */
  const val EXTRA_OPEN = "dev.disnans.notifier.OPEN"

  fun createChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(NotificationManager::class.java)
    // 消すと、Android の通知の設定からも項目が無くなる
    runCatching { nm.deleteNotificationChannel(OLD_CHANNEL_CONNECTION) }
    nm.createNotificationChannel(
      NotificationChannel(CHANNEL_MESSAGES, "メッセージ", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "メンションやスレッドへの返信"
      }
    )
  }

  /**
   * 以前の版の常駐サービスが残した通知を消す。更新の直後に呼ぶ（その時点では、同じ ID の通話の通知は無い）。
   * 常駐の通知は、更新でサービスと一緒に消えている。
   */
  fun removeOldService(context: Context) {
    createChannels(context)
    context.getSystemService(NotificationManager::class.java).cancel(OLD_ASK_OPEN_ID)
  }

  /** 通知を押したときの、アプリを開く Intent */
  fun openAppIntent(context: Context, requestCode: Int): PendingIntent {
    val intent = (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      if (requestCode != 0) {
        putExtra(EXTRA_OPEN, true)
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
   * [account] は、既読の位置と通知のタグに使う（[NotifyPolicy.accountKey]）。
   */
  fun show(context: Context, n: DisnansPush.Notify, account: String): Boolean {
    val logId = n.messageId ?: if (n.sample) "sample" else "-"
    // アプリが前面にあるときは、アプリ内の表示に任せる（サンプルは確認用なので必ず出す）
    if (!n.sample && isAppInForeground()) {
      DiagLog.i("[notify] 受信 $logId: アプリが前面なので通知しません")
      return false
    }
    val prefs = Prefs(context)
    // 既読のメッセージと、二重に届いたものは、出さない
    if (!NotifyPolicy.shouldShow(n.messageId, prefs.lastRead(account), prefs.shownMessages)) {
      DiagLog.i("[notify] 受信 $logId: 既読か表示済みなので通知しません")
      return false
    }
    if (n.messageId != null) prefs.shownMessages = prefs.shownMessages + n.messageId
    val id = (n.messageId ?: "sample-${System.currentTimeMillis()}").hashCode()
    // タグにアカウントとメッセージ ID を入れる（再起動のあとでも、この通知だけを既読で取り下げられるように）
    val tag = n.messageId?.let { NotifyPolicy.messageTag(account, it) }

    createChannels(context)
    val notification = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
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
      DiagLog.i("[notify] 受信 $logId: 通知を表示しました（許可=${nm.areNotificationsEnabled()}）")
      true
    } catch (ex: SecurityException) {
      // 通知が許可されていない
      DiagLog.w("[notify] received $logId: could not show the notification", ex, includeErrorMessage = true)
      false
    }
  }
}
