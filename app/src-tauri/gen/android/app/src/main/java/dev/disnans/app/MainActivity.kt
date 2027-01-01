package dev.disnans.app

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import dev.disnans.notifier.NotifierFileChooser
import dev.disnans.notifier.NotifierOrientation

class MainActivity : TauriActivity() {
  private lateinit var fileChooser: NotifierFileChooser

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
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
