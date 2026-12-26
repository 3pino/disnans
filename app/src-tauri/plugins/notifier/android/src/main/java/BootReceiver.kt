package dev.disnans.notifier

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * デバイスの起動時と、アプリの更新の後（MY_PACKAGE_REPLACED）に、有効なら常駐サービスを始める。
 * 更新は Android がアプリを終了させ、常駐は自分では戻らない
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val cause = when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED -> "デバイスが起動しました"
      Intent.ACTION_MY_PACKAGE_REPLACED -> "アプリが更新されました"
      else -> return
    }
    // 再起動や更新では通話のマイクを始めない。保存された「通話中」の印だけを消す（ネイティブの通話）
    NativeCallPrefs(context).clearWanted()
    DiagLog.init(context)
    val prefs = Prefs(context)
    DiagLog.i("[notify] $cause（有効=${prefs.enabled}）")
    if (!prefs.enabled || prefs.serverUrl.isNullOrEmpty()) return
    // pinohub がすでに通知を渡しているなら、常駐サービスは要らない。起動直後は pinohub がまだつながっていないことが多いが、
    // 始めたサービスは、pinohub がつながったら自分で止まる
    if (PushRoute.viaPinohub(context)) {
      DiagLog.i("[notify] pinohub が通知を渡すので、常駐サービスは起動しません")
      return
    }
    try {
      NotifyService.start(context)
    } catch (ex: Exception) {
      // Android 12 以降は、バックグラウンドから FGS を始められないことがある（機種や OS の版による）。
      // 黙って通知が来なくなるのを避けるため、アプリを開くよう通知する
      DiagLog.w("[notify] could not start the background service", ex, includeErrorMessage = true)
      NotifyService.askToOpen(context)
    }
  }
}
