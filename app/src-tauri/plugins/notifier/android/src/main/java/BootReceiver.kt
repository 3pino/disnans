package dev.disnans.notifier

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * デバイスの起動時と、アプリの更新の後（MY_PACKAGE_REPLACED）の片付け。ここからは何も開始しない
 * （通知は pinohub が渡し、通話は利用者の操作でのみ始める）。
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
    DiagLog.i("[notify] $cause")
    if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) NotifyShow.removeOldService(context)
  }
}
