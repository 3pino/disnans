package dev.disnans.notifier

import android.app.Activity
import android.content.Intent
import android.webkit.WebView
import app.tauri.PermissionState
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.PluginManager
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito.`when`
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock

/** Tauri makes a plugin once in a process: it has to keep working after the activity it was made with */
class PageLifecycleTest {
  @get:Rule val temp = TemporaryFolder()

  private lateinit var activity: Activity
  private lateinit var plugin: NotifierPlugin

  @Before fun load() {
    activity = activity()
    plugin = NotifierPlugin(activity)
    // Gives the plugin its handle, as Tauri does
    PluginManager.load(null, "notifier", plugin, "{}")
  }

  @Test fun aShareAfterTheActivityIsDestroyedIsKeptForTheNextPage() {
    destroy()
    plugin.onNewIntent(textShare("shared after"))
    assertTrue(takeShared("shared after"))
  }

  @Test fun aShareBeingCopiedWhenTheActivityIsDestroyedIsKept() {
    plugin.onNewIntent(textShare("shared before"))
    destroy()
    assertTrue(takeShared("shared before"))
  }

  @Test fun theListenersOfADestroyedPageAreForgotten() {
    listen("share")
    destroy()
    assertFalse(plugin.hasListener("share"))
  }

  @Test fun theEndOfAnotherActivityLeavesThePage() {
    listen("share")
    plugin.onDestroy()
    assertTrue(plugin.hasListener("share"))
  }

  @Test fun nativeCallCommandsWorkAfterTheActivityIsDestroyed() {
    destroy()
    val answer = LinkedBlockingQueue<String>()
    plugin.nativeCallSnapshot(invoke { answer.add(it) })
    // There is no call engine in this test: any answer but the one of a closed bridge
    assertNotEquals("ui_closed", JSONObject(answer.poll(5, TimeUnit.SECONDS)!!).optString("code"))
  }

  @Test fun filesCanBeDraggedIntoTheNextPage() {
    val bridge = bridge(activity)
    val dnd = NotifierDnd(bridge, NotifierShare(bridge))
    dnd.shutdown()
    dnd.install(mock(WebView::class.java))
  }

  private fun activity(): Activity {
    val activity = mock(Activity::class.java)
    doAnswer { (it.arguments[0] as Runnable).run() }.`when`(activity).runOnUiThread(any())
    `when`(activity.cacheDir).thenReturn(temp.newFolder())
    return activity
  }

  private fun destroy() {
    `when`(activity.isDestroyed).thenReturn(true)
    plugin.onDestroy()
  }

  private fun textShare(text: String): Intent {
    val intent = mock(Intent::class.java)
    `when`(intent.action).thenReturn(Intent.ACTION_SEND)
    `when`(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)).thenReturn(text)
    return intent
  }

  /** The page takes what is kept for it. The copy runs on another thread, so it asks again for a while */
  private fun takeShared(text: String): Boolean {
    repeat(100) {
      val answer = LinkedBlockingQueue<String>()
      plugin.takeShared(invoke { answer.add(it) })
      if (text in answer.poll(5, TimeUnit.SECONDS)!!) return true
      Thread.sleep(50)
    }
    return false
  }

  private fun listen(event: String) =
    plugin.registerListener(invoke("""{"event":"$event","handler":"__CHANNEL__:7"}"""))

  private fun invoke(args: String = "{}", respond: (String) -> Unit = {}) =
    Invoke(0, "command", 0, 1, { _, data -> respond(data) }, args, plugin.jsonMapper())

  private fun bridge(of: Activity) = object : NotifierBridge {
    override val activity = of
    override val prefs = Prefs(of)
    override val webView: WebView? = null
    override fun trigger(event: String, payload: JSObject) = Unit
    override fun hasListener(event: String) = false
    override fun permissionState(alias: String): PermissionState? = null
    override fun requestPermission(alias: String, invoke: Invoke, callback: String) = Unit
    override fun requestPermissions(aliases: Array<String>, invoke: Invoke, callback: String) = Unit
  }
}
