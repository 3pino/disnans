package dev.disnans.app

import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import dev.disnans.notifier.NotifierOrientation

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    applySavedOrientation()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // 動画の全画面（FullscreenVideoClient.kt）。wry は、この呼び出しのあとで WebChromeClient を付けるので、次の回で包む。
    // 付いているものを読めない Android 7 は、全画面なし
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.post { webView.webChromeClient?.let { webView.webChromeClient = FullscreenVideoClient(this, it) } }
    }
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
