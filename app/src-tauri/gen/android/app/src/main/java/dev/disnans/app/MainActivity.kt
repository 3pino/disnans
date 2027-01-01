package dev.disnans.app

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import dev.disnans.notifier.NativeCallService
import dev.disnans.notifier.NotifierFileChooser
import dev.disnans.notifier.NotifierOrientation
import dev.disnans.notifier.NotifierPlugin
import dev.disnans.screen.ScreenPlugin
import dev.disnans.systembars.SystemBarsPlugin

class MainActivity : TauriActivity() {
  private lateinit var fileChooser: NotifierFileChooser
  /** The intent this activity was created with was not delivered before */
  private var newLaunch = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Before super: the plugins read the intent when they load
    newLaunch = NotifierPlugin.isNewLaunch(intent, savedInstanceState != null)
    // Before super: the callback added first runs last, when the page history and full-screen video have passed on BACK
    onBackPressedDispatcher.addCallback(this, keepCallOnBack)
    super.onCreate(savedInstanceState)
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

  /**
   * BACK finishes the activity unless the home screen launched it (a notification or another app did). The process
   * ends with the activity, and a call drops until its service is restarted.
   */
  private val keepCallOnBack = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      if (NativeCallService.running) {
        moveTaskToBack(true)
        return
      }
      isEnabled = false
      onBackPressedDispatcher.onBackPressed()
      isEnabled = true
    }
  }

  /** Tauri makes its plugins once in a process and does not load them again for a later activity */
  private fun attachPlugins(webView: WebView) {
    NotifierPlugin.attach(this, webView, newLaunch)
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
