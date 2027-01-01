package dev.disnans.app

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import dev.disnans.notifier.NotifierFileChooser
import dev.disnans.notifier.NotifierOrientation
import dev.disnans.notifier.NotifierPlugin
import dev.disnans.screen.ScreenPlugin
import dev.disnans.systembars.SystemBarsPlugin

class MainActivity : TauriActivity() {
  private lateinit var fileChooser: NotifierFileChooser
  /** Android is restoring an activity, whose intent was handled before */
  private var restored = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    restored = savedInstanceState != null
    // Before the activity starts: a result that waited for a recreated activity is delivered then
    fileChooser = NotifierFileChooser(this)
    applySavedOrientation()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Full-screen video and the file chooser (FullscreenVideoClient.kt). wry sets its WebChromeClient after this
    // call, so it is wrapped in the next turn.
    webView.post { webView.webChromeClient?.let { webView.webChromeClient = FullscreenVideoClient(this, it, fileChooser) } }
    attachPlugins(webView)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // A restored activity gets a new intent before Tauri has loaded its plugins: they read it here when they load
    setIntent(intent)
  }

  /** Tauri makes its plugins once in a process and does not load them again for a later activity */
  private fun attachPlugins(webView: WebView) {
    // An activity opened from the recent apps has the intent which was handled the first time
    val newIntent = !restored && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
    NotifierPlugin.attach(this, webView, newIntent)
    ScreenPlugin.attach(this, webView)
    SystemBarsPlugin.attach(this)
  }

  /**
   * このデバイスで選んだ画面の向きを、WebView の読み込みの前に適用する（notifier プラグインの set_orientation が保存した値）。
   * 保存がなければ manifest のまま。保存の名前とキーは notifier プラグイン（NotifierOrientation）が持つ。
   */
  private fun applySavedOrientation() {
    val orientation = NotifierOrientation.requested(NotifierOrientation.saved(this)) ?: return
    requestedOrientation = orientation
  }
}
