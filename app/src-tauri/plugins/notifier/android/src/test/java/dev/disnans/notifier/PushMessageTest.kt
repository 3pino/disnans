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
  fun pinohub_takes_over_only_while_connected_to_the_server() {
    assertTrue(PushRoute.viaPinohub(true, false, "http://s:8100", "connected"))
    assertFalse(PushRoute.viaPinohub(true, false, "http://s:8100", "connecting"))
    assertFalse(PushRoute.viaPinohub(true, false, "http://s:8100", "off"))
    assertFalse(PushRoute.viaPinohub(true, false, "", "connected"))
    assertFalse(PushRoute.viaPinohub(true, true, "http://s:8100", "connected"))
    assertFalse(PushRoute.viaPinohub(false, false, "", "off"))
  }

  @Test
  fun the_account_base_follows_the_saved_address_then_pinohubs() {
    // 保存済みがあれば、これまでの経路と同じ値（既読の位置と通知のタグが同じになる）
    assertEquals("http://s:8100/disnans", PushRoute.base("http://s:8100/disnans/", "http://other:8100"))
    assertEquals("http://s:8100/disnans", PushRoute.base(null, "http://s:8100/"))
    assertEquals("http://s:8100/disnans", PushRoute.base("", "http://s:8100"))
    assertNull(PushRoute.base(null, ""))
  }

  @Test
  fun the_same_account_key_comes_from_both_routes() {
    val ws = NotifyPolicy.accountKey("http://s:8100/disnans", "U1")
    val push = NotifyPolicy.accountKey(PushRoute.base("http://s:8100/disnans", "")!!, "U1")
    assertEquals(ws, push)
  }
}
