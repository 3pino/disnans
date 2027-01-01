package dev.disnans.notifier

import android.app.Activity
import android.content.Intent
import android.webkit.WebView
import app.tauri.PermissionState
import app.tauri.plugin.CHANNEL_PREFIX
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.PluginManager
import com.fasterxml.jackson.annotation.JsonAutoDetect
import com.fasterxml.jackson.annotation.PropertyAccessor
import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.databind.DeserializationContext
import com.fasterxml.jackson.databind.JsonDeserializer
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.module.SimpleModule
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyBoolean
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito.`when`
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify

/** Tauri makes a plugin once in a process: it has to keep working after the activity it was made with */
class PageLifecycleTest {
  @get:Rule val temp = TemporaryFolder()

  private lateinit var activity: Activity
  private lateinit var plugin: NotifierPlugin
  /** What was sent to the listeners of the pages */
  private val sent = LinkedBlockingQueue<String>()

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

  @Test fun onlyThePageOfTheNextActivityGetsAShare() {
    listen("share")
    destroy()
    open(activity())
    listen("share")
    plugin.onNewIntent(textShare("to the new page"))
    assertTrue("to the new page" in sent.poll(5, TimeUnit.SECONDS)!!)
    assertNull(sent.poll(200, TimeUnit.MILLISECONDS))
  }

  @Test fun thePageOfTheNextActivityGetsTheCallButtons() {
    destroy()
    assertNull(CallService.actionSink)
    open(activity())
    listen("call_action")
    assertTrue(CallService.actionSink!!("mute"))
    assertTrue("mute" in sent.poll(5, TimeUnit.SECONDS)!!)
  }

  @Test fun whatALaterActivityWasOpenedWithIsKeptForItsPage() {
    destroy()
    val intent = textShare("opened with")
    val next = activity()
    `when`(next.intent).thenReturn(intent)
    open(next, newIntent = true)
    assertTrue(takeShared("opened with"))
  }

  @Test fun theIntentOfARestoredActivityIsNotDeliveredAgain() {
    destroy()
    val next = activity()
    open(next)
    verify(next, never()).intent
  }

  @Test fun theShareOfARestoredActivityIsNotTakenAgain() {
    val intent = textShare("taken before")
    assertFalse(NotifierPlugin.isNewLaunch(intent, restored = true))
    // What load does with the intent of the activity
    plugin.onNewIntent(intent)
    assertFalse(takeShared("taken before", tries = 10))
  }

  @Test fun theShareOfAnActivityOpenedFromTheRecentAppsIsNotTakenAgain() {
    val intent = textShare("taken before")
    `when`(intent.flags).thenReturn(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
    assertFalse(NotifierPlugin.isNewLaunch(intent, restored = false))
    plugin.onNewIntent(intent)
    assertFalse(takeShared("taken before", tries = 10))
  }

  @Test fun theShareWhichOpensAnActivityIsTaken() {
    val intent = textShare("opens the app")
    assertTrue(NotifierPlugin.isNewLaunch(intent, restored = false))
    plugin.onNewIntent(intent)
    assertTrue(takeShared("opens the app"))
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

  private fun open(next: Activity, newIntent: Boolean = false) =
    plugin.reopen(next, mock(WebView::class.java), newIntent)

  private fun textShare(text: String): Intent {
    val intent = mock(Intent::class.java)
    `when`(intent.action).thenReturn(Intent.ACTION_SEND)
    `when`(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)).thenReturn(text)
    // The plugin marks the intent whose share it took
    val marks = HashSet<String>()
    doAnswer { marks.add(it.arguments[0] as String); intent }.`when`(intent).putExtra(anyString(), anyBoolean())
    `when`(intent.getBooleanExtra(anyString(), anyBoolean())).thenAnswer { it.arguments[0] in marks }
    return intent
  }

  /** The page takes what is kept for it. The copy runs on another thread, so it asks again for a while */
  private fun takeShared(text: String, tries: Int = 100): Boolean {
    repeat(tries) {
      val answer = LinkedBlockingQueue<String>()
      plugin.takeShared(invoke { answer.add(it) })
      if (text in answer.poll(5, TimeUnit.SECONDS)!!) return true
      Thread.sleep(50)
    }
    return false
  }

  private var channel = 0L

  /** A page listens for an event. Its channel records what is sent instead of calling into Rust */
  private fun listen(event: String) {
    val args = """{"event":"$event","handler":"$CHANNEL_PREFIX${++channel}"}"""
    plugin.registerListener(invoke(args, recording))
  }

  private val recording = ObjectMapper()
    .setVisibility(PropertyAccessor.FIELD, JsonAutoDetect.Visibility.ANY)
    .registerModule(
      SimpleModule().addDeserializer(
        Channel::class.java,
        object : JsonDeserializer<Channel>() {
          override fun deserialize(parser: JsonParser, context: DeserializationContext) =
            Channel(parser.valueAsString.removePrefix(CHANNEL_PREFIX).toLong(), { sent.add(it) }, ObjectMapper())
        },
      ),
    )

  private fun invoke(args: String = "{}", mapper: ObjectMapper = plugin.jsonMapper(), respond: (String) -> Unit = {}) =
    Invoke(0, "command", 0, 1, { _, data -> respond(data) }, args, mapper)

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
