package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 既読の位置を進めて、通知を取り下げる処理を、偽物の口で確認する */
class ReadMarkersTest {
  private val base = "http://srv"
  private val a = NotifyPolicy.accountKey(base, "u-a")
  private val b = NotifyPolicy.accountKey(base, "u-b")

  private class Markers : MarkerStore {
    val values = HashMap<String, String>()
    var writes = 0
    override fun lastRead(account: String): String? = values[account]
    override fun setLastRead(account: String, messageId: String) {
      writes++
      values[account] = messageId
    }
  }

  private class Notes(initial: List<NotifyPolicy.ActiveNote>) : NoteStore {
    val list = initial.toMutableList()
    val cancelled = mutableListOf<NotifyPolicy.ActiveNote>()
    override fun active() = list.toList()
    override fun cancel(tag: String?, id: Int) {
      cancelled += NotifyPolicy.ActiveNote(tag, id)
      list.removeAll { it.tag == tag && it.id == id }
    }
  }

  private fun note(account: String, id: String) = NotifyPolicy.ActiveNote(NotifyPolicy.messageTag(account, id), id.hashCode())

  private val callNote = NotifyPolicy.ActiveNote("call-tag", 99)

  @Test
  fun cancels_only_this_accounts_read_notes() {
    val markers = Markers()
    val notes = Notes(listOf(note(a, "01"), note(a, "02"), note(a, "03"), note(b, "01"), callNote))
    assertEquals(2, applyReadMarker(a, "02", markers, notes))
    assertEquals("02", markers.values[a])
    // 未読の 03・別のアカウントの 01・通話の通知は残る
    assertEquals(setOf(note(a, "03"), note(b, "01"), callNote), notes.list.toSet())
  }

  @Test
  fun the_marker_never_moves_back() {
    val markers = Markers().apply { values[a] = "06" }
    val notes = Notes(listOf(note(a, "05"), note(a, "07")))
    // 古い位置が後から届いても戻さず、書き込まない。保存済みの位置まで読んだ通知は取り下げる
    assertEquals(1, applyReadMarker(a, "01", markers, notes))
    assertEquals("06", markers.values[a])
    assertEquals(0, markers.writes)
    assertEquals(listOf(note(a, "07")), notes.list)
  }

  @Test
  fun nothing_to_cancel_still_keeps_the_position() {
    val markers = Markers()
    val notes = Notes(emptyList())
    assertEquals(0, applyReadMarker(a, "04", markers, notes))
    assertEquals("04", markers.values[a])
    assertTrue(notes.cancelled.isEmpty())
  }
}
