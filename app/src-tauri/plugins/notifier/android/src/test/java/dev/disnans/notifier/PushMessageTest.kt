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
    fun of(installed: Boolean, denied: Boolean, url: String, state: String, other: Boolean = false) =
      PushRoute.delivery(installed, denied, url, state) { other }
    assertEquals(Delivery.OK, of(true, false, "http://s:8100", "connected"))
    assertEquals(Delivery.CONNECTING, of(true, false, "http://s:8100", "connecting"))
    assertEquals(Delivery.STOPPED, of(true, false, "http://s:8100", "off"))
    assertEquals(Delivery.NO_SERVER, of(true, false, "", "off"))
    assertEquals(Delivery.DENIED, of(true, true, "", "off"))
    assertEquals(Delivery.ABSENT, of(false, false, "", "off"))
    assertEquals(Delivery.OTHER_SERVER, of(true, false, "http://other:8100", "connected", other = true))
  }

  @Test
  fun the_server_is_not_asked_unless_pinohub_is_connected() {
    var asked = 0
    for (state in listOf("off", "connecting")) {
      PushRoute.delivery(true, false, "http://s:8100", state) {
        asked++
        true
      }
    }
    assertEquals(0, asked)
  }

  private fun me(id: String) = PushRoute.Reply(200, """{"id":"$id","login_name":"x"}""")

  @Test
  fun the_same_address_is_the_same_server_without_asking() {
    val asked = mutableListOf<String>()
    val get = { url: String ->
      asked += url
      null
    }
    assertFalse(PushRoute.isOtherServer("http://s:8100/disnans", "http://s:8100", get))
    assertFalse(PushRoute.isOtherServer("HTTP://S:8100/disnans/", "http://s:8100/", get))
    assertFalse(PushRoute.isOtherServer(null, "http://s:8100", get))
    assertTrue(asked.isEmpty())
  }

  @Test
  fun another_way_of_writing_the_address_is_checked_with_the_user_id() {
    fun other(pinohub: PushRoute.Reply?, own: PushRoute.Reply?): Boolean =
      PushRoute.isOtherServer("http://pc:8100/disnans", "http://100.1.2.3:8100") {
        if (it == "http://pc:8100/disnans/api/me") own
        else {
          assertEquals("http://100.1.2.3:8100/disnans/api/me", it)
          pinohub
        }
      }
    // 同じ利用者の ID なら、同じサーバー
    assertFalse(other(me("U1"), me("U1")))
    assertTrue(other(me("U2"), me("U1")))
    // pinohub のサーバーに disnans が無い
    assertTrue(other(PushRoute.Reply(404, ""), me("U1")))
    // 確認できないときは、別のサーバーとはしない
    assertFalse(other(null, me("U1")))
    assertFalse(other(me("U2"), null))
    assertFalse(other(me("U2"), PushRoute.Reply(500, "")))
    assertFalse(other(PushRoute.Reply(200, "not json"), me("U1")))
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
  fun the_account_key_stays_the_same_as_before() {
    // 以前の版が保存した既読の位置を、引き続き使う
    val saved = NotifyPolicy.accountKey("http://s:8100/disnans", "U1")
    val push = NotifyPolicy.accountKey(PushRoute.base("http://s:8100/disnans", "")!!, "U1")
    assertEquals(saved, push)
  }
}
