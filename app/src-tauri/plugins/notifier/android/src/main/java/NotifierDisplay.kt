package dev.disnans.notifier

import android.os.Build
import android.webkit.WebView
import app.tauri.plugin.Invoke

/**
 * 画面の向き（起動時に MainActivity が使う値と同じ保存）と、通話中に WebView を動かし続けるかどうか。
 */
internal class NotifierDisplay(private val bridge: NotifierBridge) {
  private val activity get() = bridge.activity

  /** 通話中に裏へ回っても WebView を動かし続けるか（JS が通話の参加時に決める。既定は動かし続ける） */
  @Volatile
  private var keepWebView = true

  /**
   * 画面の向き。`portrait` は自動回転が ON でも縦に固定、`user` はシステムの設定に従い、
   * `sensor` はシステムの設定が OFF でもセンサーで回す。
   * `startup`（全画面のメディアを見ていないときの向き）は常駐サービスの設定と同じ SharedPreferences に残し、次の起動では MainActivity が WebView の読み込みの前に使う。
   */
  fun setOrientation(invoke: Invoke) {
    val args = invoke.parseArgs(SetOrientationArgs::class.java)
    val orientation = NotifierOrientation.requested(args.mode)
    if (orientation == null || NotifierOrientation.requested(args.startup) == null) {
      invoke.reject("invalid_orientation")
      return
    }
    bridge.prefs.orientation = args.startup
    activity.runOnUiThread { activity.requestedOrientation = orientation }
    invoke.resolve()
  }

  /** 通話の参加時に JS から呼ぶ。false なら、裏に回ったとき WebView を止めたままにする */
  fun setKeepWebView(invoke: Invoke) {
    val args = invoke.parseArgs(SetKeepWebViewArgs::class.java)
    keepWebView = args.enabled
    if (args.enabled) raiseRendererPriority()
    invoke.resolve()
  }

  /**
   * レンダラー（WebView の描画・JS のプロセス）の優先度を、表示されていなくても下げないようにする。
   * 既定では裏に回った WebView の優先度が下がり、JS が止められやすい。Android 8 未満には無い設定。
   */
  private fun raiseRendererPriority() {
    val view: WebView = bridge.webView ?: return
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    activity.runOnUiThread {
      view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
      DiagLog.i("[call] レンダラーの優先度を下げないようにしました")
    }
  }

  /**
   * 通話中は、画面を消したり別のアプリに切り替えたりしても WebView を止めない。
   * TauriActivity.onPause は、WryActivity の onPause（WebView.onPause()）のあとに、この処理を呼ぶ。
   * そのため、ここで動かし直すと WebView は動いたままになる（タイマーと音の経路を保つ）。
   * JS は通話の参加時に enabled=true を送る（現在の JS に false を送る経路は無い）。
   */
  fun onPause() {
    if (!CallService.running) {
      DiagLog.i(DiagLog.numbered("[app] went to the background"))
      return
    }
    if (!keepWebView) {
      DiagLog.i(DiagLog.numbered("[call] onPause: disabled, so the WebView stays paused"))
      return
    }
    bridge.webView?.onResume()
    bridge.webView?.resumeTimers()
    DiagLog.i(DiagLog.numbered("[call] onPause: keeping the WebView running"))
  }

  /** 裏から戻ったときの記録（WebView の状態は onPause のときに決めている） */
  fun onResume() {
    if (!CallService.running) {
      DiagLog.i(DiagLog.numbered("[app] back to the foreground"))
      return
    }
    DiagLog.i(DiagLog.numbered("[call] onResume: the WebView ${if (keepWebView) "kept running" else "stayed paused"}"))
  }
}
