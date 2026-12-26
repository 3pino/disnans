package dev.disnans.notifier

import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import app.tauri.PermissionState
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.util.concurrent.Executors

/** 通知の許可・通知が届くかの状態・通知から開いたときの行き先。通知は pinohub が渡す（[DisnansPushHandler]） */
internal class NotifierNotify(private val bridge: NotifierBridge) {
  private val activity get() = bridge.activity
  private val prefs get() = bridge.prefs

  /** 状態の確認は通信することがあるので、画面のスレッドではやらない */
  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "disnans-notify-status").apply { isDaemon = true } }

  /** 通知から起動したときの行き先。JS の準備ができたら take_launch_target で受け取る */
  private var launchTarget: JSObject? = null

  /** 読み込み（プラグインの load から）。通知のチャンネルを作り、起動時の行き先を読む */
  fun load() {
    NotifyShow.createChannels(activity)
    launchTarget = targetOf(activity.intent)
  }

  /** アプリが起動している間に通知が開かれた。JS がリスナーを付けていれば直接、なければ take_launch_target で受け取る */
  fun onNewIntent(intent: Intent) {
    val target = targetOf(intent) ?: return
    if (bridge.hasListener("open")) bridge.trigger("open", target) else launchTarget = target
  }

  private fun targetOf(intent: Intent?): JSObject? {
    if (intent?.getBooleanExtra(NotifyShow.EXTRA_OPEN, false) != true) return null
    val target = JSObject()
    // 同じ intent で2回開かないようにする
    intent.removeExtra(NotifyShow.EXTRA_OPEN)
    return target
  }

  fun takeLaunchTarget(invoke: Invoke) {
    val ret = JSObject()
    ret.put("target", launchTarget)
    launchTarget = null
    invoke.resolve(ret)
  }

  /** 接続先を保存する（通知のアカウントと、pinohub のサーバーが別かどうかの確認に使う） */
  fun setServer(invoke: Invoke) {
    prefs.serverUrl = invoke.parseArgs(ServerArgs::class.java).serverUrl
    invoke.resolve()
  }

  fun status(invoke: Invoke) {
    worker.execute {
      val ret = JSObject()
      ret.put("permission", NotificationManagerCompat.from(activity).areNotificationsEnabled())
      ret.put("delivery", PushRoute.delivery(activity).code)
      invoke.resolve(ret)
    }
  }

  /** 通知の許可を求める（Android 13 以降）。結果は status と同じ形で返す */
  fun requestPermission(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      bridge.permissionState("notifications") == PermissionState.GRANTED
    ) {
      status(invoke)
    } else {
      bridge.requestPermission("notifications", invoke, PERMISSION_CALLBACK)
    }
  }

  /** 許可の結果（@PermissionCallback から） */
  fun permissionResult(invoke: Invoke) {
    status(invoke)
  }

  companion object {
    /** @PermissionCallback の名前（プラグインの同名のメソッドに対応する） */
    const val PERMISSION_CALLBACK = "permissionCallback"
  }
}
