package dev.disnans.app

import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import dev.disnans.notifier.NotifierFileChooser

/**
 * 動画の全画面。wry の WebChromeClient は、全画面の要求をすぐに終えるので、この包みで受ける。
 * ファイルの選択は [files] が扱う。ほかの呼び出し（ダイアログ・権限など）は、wry のものにそのまま渡す。
 * wry が WebChromeClient で上書きするものを増やしたら、ここにも足す。
 */
class FullscreenVideoClient(
  private val activity: ComponentActivity,
  private val wry: WebChromeClient,
  private val files: NotifierFileChooser,
) : WebChromeClient() {
  private var fullscreen: View? = null
  private var fullscreenDone: CustomViewCallback? = null
  private var back: OnBackPressedCallback? = null

  /** 全画面の前に出ていたバー。ナビゲーションバーは、設定で隠していることがある（system-bars プラグイン） */
  private var barsBefore = 0

  override fun onShowCustomView(view: View, callback: CustomViewCallback) {
    if (fullscreen != null) {
      callback.onCustomViewHidden()
      return
    }
    fullscreen = view
    fullscreenDone = callback
    barsBefore = visibleBars()
    view.setBackgroundColor(Color.BLACK)
    (activity.window.decorView as ViewGroup).addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    val bars = WindowCompat.getInsetsController(activity.window, view)
    bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    bars.hide(WindowInsetsCompat.Type.systemBars())
    // 後から足したものが先に呼ばれる: 「戻る」は、まず全画面を終える
    back = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() = leave()
    }.also { activity.onBackPressedDispatcher.addCallback(it) }
  }

  override fun onHideCustomView() = leave()

  private fun visibleBars(): Int {
    val insets = ViewCompat.getRootWindowInsets(activity.window.decorView) ?: return WindowInsetsCompat.Type.systemBars()
    return listOf(WindowInsetsCompat.Type.statusBars(), WindowInsetsCompat.Type.navigationBars())
      .filter { insets.isVisible(it) }
      .fold(0) { all, type -> all or type }
  }

  private fun leave() {
    val view = fullscreen ?: return
    fullscreen = null
    back?.remove()
    back = null
    (activity.window.decorView as ViewGroup).removeView(view)
    if (barsBefore != 0) WindowCompat.getInsetsController(activity.window, activity.window.decorView).show(barsBefore)
    fullscreenDone?.onCustomViewHidden()
    fullscreenDone = null
  }

  override fun onPermissionRequest(request: PermissionRequest) = wry.onPermissionRequest(request)

  override fun getDefaultVideoPoster(): Bitmap? = wry.defaultVideoPoster

  override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean = wry.onJsAlert(view, url, message, result)

  override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean = wry.onJsConfirm(view, url, message, result)

  override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String, result: JsPromptResult): Boolean =
    wry.onJsPrompt(view, url, message, defaultValue, result)

  override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
    wry.onGeolocationPermissionsShowPrompt(origin, callback)

  override fun onShowFileChooser(webView: WebView, filePathCallback: ValueCallback<Array<Uri?>?>, fileChooserParams: FileChooserParams): Boolean =
    files.show(filePathCallback, fileChooserParams) || wry.onShowFileChooser(webView, filePathCallback, fileChooserParams)

  override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean = wry.onConsoleMessage(consoleMessage)

  override fun onReceivedTitle(view: WebView, title: String) = wry.onReceivedTitle(view, title)
}
