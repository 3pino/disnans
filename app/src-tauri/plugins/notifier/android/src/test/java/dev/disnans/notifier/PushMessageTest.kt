package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushMessageTest {
  // サーバー（pino-works-server の disnans の notify.rs）が送る形そのもの
  private val notify = """
    {"type":"notify","user_id":"U1","title":"alice mentioned you","body":"@bob 見て","message_id":"M1","sample":false}
  """.trimIndent()

  @Test
  fun reads_a_notification() {
    val n = DisnansPush.parse(notify) as DisnansPush.Notify
    assertEquals("U1", n.userId)
    assertEquals("alice mentioned you", n.title)
    assertEquals("@bob 見て", n.body)
    assertEquals("M1", n.messageId)
    assertFalse(n.sample)
  }

  @Test
  fun a_sample_has_no_message_id() {
    val n = DisnansPush.parse("""{"type":"notify","user_id":"U1","title":"disnans","body":"b","message_id":null,"sample":true}""") as DisnansPush.Notify
    assertNull(n.messageId)
    assertTrue(n.sample)
  }

  @Test
  fun reads_a_read_position() {
    val r = DisnansPush.parse("""{"type":"read","user_id":"U1","last_read_id":"M9"}""") as DisnansPush.Read
    assertEquals("U1", r.userId)
    assertEquals("M9", r.lastReadId)
  }

  @Test
  fun unknown_or_broken_is_ignored() {
    assertEquals(DisnansPush.Unknown, DisnansPush.parse("""{"type":"future"}"""))
    assertEquals(DisnansPush.Unknown, DisnansPush.parse("""{"type":"read","user_id":"U1"}"""))
    assertEquals(DisnansPush.Unknown, DisnansPush.parse("""{"type":"read","user_id":"U1","last_read_id":""}"""))
    assertEquals(DisnansPush.Unknown, DisnansPush.parse("not json"))
    assertEquals(DisnansPush.Unknown, DisnansPush.parse(""))
    assertEquals(DisnansPush.Unknown, DisnansPush.parse("[1]"))
  }

  @Test
  fun the_delivery_state_follows_pinohub() {
    fun of(installed: Boolean, denied: Boolean, url: String, state: String, error: String = "") =
      PushRoute.delivery(installed, denied, url, state, error)
    assertEquals(Delivery.OK, of(true, false, "http://s:8100", "connected"))
    assertEquals(Delivery.CONNECTING, of(true, false, "http://s:8100", "connecting"))
    assertEquals(Delivery.UNREACHABLE, of(true, false, "http://s:8100", "connecting", "timeout"))
    assertEquals(Delivery.STOPPED, of(true, false, "http://s:8100", "off"))
    assertEquals(Delivery.NO_SERVER, of(true, false, "", "off"))
    assertEquals(Delivery.DENIED, of(true, true, "", "off"))
    assertEquals(Delivery.ABSENT, of(false, false, "", "off"))
  }

  @Test
  fun the_account_base_is_pinohubs_server() {
    assertEquals("http://s:8100/disnans", PushRoute.base("http://s:8100/"))
    assertEquals("http://s:8100/disnans", PushRoute.base("http://s:8100"))
    assertNull(PushRoute.base(""))
  }

  @Test
  fun the_account_key_stays_the_same_as_before() {
    // 以前の版が保存した既読の位置を、引き続き使う（以前の版は、アプリの接続先から作った）
    val saved = NotifyPolicy.accountKey("http://s:8100/disnans", "U1")
    val push = NotifyPolicy.accountKey(PushRoute.base("http://s:8100")!!, "U1")
    assertEquals(saved, push)
  }
}
