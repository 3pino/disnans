package dev.disnans.notifier

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.webkit.WebView
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import dev.threepino.diag.DeviceState

/**
 * notifier プラグインの本体。命令の名前と権限（build.rs・default.toml）はここに対応する。
 * 中身は機能ごとのクラス（共有・写真・表示・通話・通知・診断）にあり、このクラスは配るだけ。
 */
@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
    // 最近の画像（写真アプリの一覧）。33 以上は READ_MEDIA_IMAGES、34 以上の部分的な許可は VISUAL_USER_SELECTED、
    // 32 以下は READ_EXTERNAL_STORAGE。文字列で書く（コンパイルの SDK の版に依らない）
    Permission(strings = ["android.permission.READ_MEDIA_IMAGES"], alias = "media"),
    Permission(strings = ["android.permission.READ_MEDIA_VISUAL_USER_SELECTED"], alias = "visual"),
    Permission(strings = ["android.permission.READ_EXTERNAL_STORAGE"], alias = "storage")
  ]
)
class NotifierPlugin(private var activity: Activity) : Plugin(activity) {
  private val prefs = Prefs(activity)

  private var webView: WebView? = null
  private val pageListeners = PageListeners(this)

  /** 機能が使う、このプラグインの接点（Plugin の保護された members は、ここでだけ包む） */
  private val bridge: NotifierBridge = object : NotifierBridge {
    override val activity: Activity get() = this@NotifierPlugin.activity
    override val prefs: Prefs get() = this@NotifierPlugin.prefs
    override val webView: WebView? get() = this@NotifierPlugin.webView
    override fun trigger(event: String, payload: JSObject) = this@NotifierPlugin.trigger(event, payload)
    override fun hasListener(event: String): Boolean = this@NotifierPlugin.hasListener(event)
    override fun permissionState(alias: String): PermissionState? = this@NotifierPlugin.getPermissionState(alias)
    override fun requestPermission(alias: String, invoke: Invoke, callback: String) =
      this@NotifierPlugin.requestPermissionForAlias(alias, invoke, callback)
    override fun requestPermissions(aliases: Array<String>, invoke: Invoke, callback: String) =
      this@NotifierPlugin.requestPermissionForAliases(aliases, invoke, callback)
  }

  private val share = NotifierShare(bridge)
  private val dnd = NotifierDnd(bridge, share)
  private val media = NotifierMedia(bridge)
  private val display = NotifierDisplay(bridge)
  private val call = NotifierCall(bridge)
  private val notifications = NotifierNotify(bridge)
  private val connection = NotifierConnection(bridge)

  override fun load(webView: WebView) {
    instance = this
    DiagLog.init(activity)
    DiagLog.i(DiagLog.numbered("[app] started ${DeviceState.appVersion(activity)}"))
    notifications.load()
    share.handle(activity.intent)
    openPage(webView)
  }

  /**
   * The WebView of a later activity: Tauri keeps this instance and does not call [load] again.
   * [newIntent] is false when Android restores an activity, whose intent was handled before.
   */
  internal fun reopen(activity: Activity, webView: WebView, newIntent: Boolean) {
    this.activity = activity
    pageListeners.forget()
    DiagLog.i(DiagLog.numbered("[app] opening a new activity"))
    openPage(webView)
    if (newIntent) onNewIntent(activity.intent)
  }

  private fun openPage(webView: WebView) {
    this.webView = webView
    call.load()
    dnd.install(webView)
  }

  override fun onDestroy() {
    // Tauri reports every activity. One which ends after the next was created must leave the new page alone
    if (!activity.isDestroyed) return
    DiagLog.i(DiagLog.numbered("[app] closing the activity (call=${CallService.running} native call=${NativeCallService.running})"))
    call.close()
    webView = null
    pageListeners.forget()
    dnd.shutdown()
    share.shutdown()
  }

  @Command
  override fun registerListener(invoke: Invoke) {
    pageListeners.note(invoke)
    super.registerListener(invoke)
  }

  /** アプリが起動している間に通知が開かれた、または共有された */
  override fun onNewIntent(intent: Intent) {
    if (share.handle(intent)) return
    notifications.onNewIntent(intent)
  }

  /**
   * 通話中は WebView を止めない（display が決める）。
   * TauriActivity.onPause は、WryActivity の onPause（WebView.onPause()）のあとに、この処理を呼ぶ。
   */
  override fun onPause() {
    display.onPause()
  }

  override fun onResume() {
    display.onResume()
  }

  @Command
  fun nativeCallStart(invoke: Invoke) = call.nativeStart(invoke)

  @PermissionCallback
  private fun nativeMicrophonePermission(invoke: Invoke) = call.microphonePermissionResult(invoke)

  @Command
  fun nativeCallStop(invoke: Invoke) = call.nativeStop(invoke)

  @Command
  fun nativeCallSnapshot(invoke: Invoke) = call.nativeSnapshot(invoke)

  @Command
  fun nativeCallControl(invoke: Invoke) = call.nativeControl(invoke)

  @Command
  fun nativeCallKick(invoke: Invoke) = call.nativeKick(invoke)

  @Command
  fun nativeCallEmit(invoke: Invoke) = call.nativeEmit(invoke)

  @Command
  fun takeCallActions(invoke: Invoke) = call.takeCallActions(invoke)

  @Command
  fun startCall(invoke: Invoke) = call.startCall(invoke)

  @Command
  fun stopCall(invoke: Invoke) = call.stopCall(invoke)

  @Command
  fun listAudioOutputs(invoke: Invoke) = call.listAudioOutputs(invoke)

  @Command
  fun setAudioOutput(invoke: Invoke) = call.setAudioOutput(invoke)

  /** 起動時（コールドスタート）に共有されていた分を受け取る */
  @Command
  fun takeShared(invoke: Invoke) = share.take(invoke)

  @Command
  fun startDrag(invoke: Invoke) = dnd.startDrag(invoke)

  @Command
  fun startDeferredDrag(invoke: Invoke) = dnd.startDeferredDrag(invoke)

  @Command
  fun provideDndFile(invoke: Invoke) = dnd.provideDndFile(invoke)

  @Command
  fun recentImages(invoke: Invoke) = media.recentImages(invoke)

  @Command
  fun requestRecentImagesPermission(invoke: Invoke) = media.requestRecentImagesPermission(invoke)

  @PermissionCallback
  private fun recentImagesPermissionCallback(invoke: Invoke) = media.recentPermissionResult(invoke)

  @Command
  fun readImage(invoke: Invoke) = media.readImage(invoke)

  @Command
  fun clipboardImage(invoke: Invoke) = media.clipboardImage(invoke)

  @Command
  fun clipboardPeek(invoke: Invoke) = media.clipboardPeek(invoke)

  @Command
  fun clipboardText(invoke: Invoke) = media.clipboardText(invoke)

  @Command
  fun setOrientation(invoke: Invoke) = display.setOrientation(invoke)

  /** 裏に回ったときも WebView を動かし続けるか */
  @Command
  fun setKeepWebView(invoke: Invoke) = display.setKeepWebView(invoke)

  @Command
  fun connectionFacts(invoke: Invoke) = connection.facts(invoke)

  @Command
  fun openSettings(invoke: Invoke) = connection.openSettings(invoke)

  @Command
  fun takeLaunchTarget(invoke: Invoke) = notifications.takeLaunchTarget(invoke)

  @Command
  fun status(invoke: Invoke) = notifications.status(invoke)

  @Command
  fun requestPermission(invoke: Invoke) = notifications.requestPermission(invoke)

  @PermissionCallback
  private fun permissionCallback(invoke: Invoke) = notifications.permissionResult(invoke)

  companion object {
    private var instance: NotifierPlugin? = null

    /**
     * Returns whether the intent an activity was created with is new. A restored activity, and one opened from the
     * recent apps, gets the intent it was first opened with: its share was taken then, and is not taken again.
     * MainActivity calls this before [load].
     */
    fun isNewLaunch(intent: Intent, restored: Boolean): Boolean {
      if (!restored && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) return true
      NotifierShare.markTaken(intent)
      return false
    }

    /** MainActivity calls this for each WebView it gets. Does nothing before [load] */
    fun attach(activity: Activity, webView: WebView, newIntent: Boolean) {
      instance?.reopen(activity, webView, newIntent)
    }
  }
}
