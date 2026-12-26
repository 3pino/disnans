package dev.disnans.screen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 見ているかの合図（screen.watch）の純粋な部分。規則と時間は JS の watch.ts と同じ */
class ScreenWatchTest {
  private fun peers(vararg p: String) = p.toSet()

  @Test fun peersWithoutASignalCountAsWatching() {
    val a = Audience()
    assertFalse(a.wanted(emptySet(), 0))
    assertTrue(a.wanted(peers("x"), 0))
    assertFalse(a.supported(peers("x")))
    a.note("x", false, 0)
    assertFalse(a.wanted(peers("x"), 0))
    assertTrue(a.supported(peers("x")))
    assertTrue("an old version keeps the video flowing", a.wanted(peers("x", "old"), 0))
    assertFalse(a.supported(peers("x", "old")))
  }

  @Test fun sendingStopsTenSecondsAfterTheLastViewerLeaves() {
    val a = Audience()
    a.note("x", true, 0)
    a.note("x", false, 1_000)
    a.note("x", false, 8_000)
    assertTrue(a.wanted(peers("x"), 10_999))
    assertFalse(a.wanted(peers("x"), 11_000))
  }

  @Test fun aSignalThatStopsArrivingCountsAsWatching() {
    val a = Audience()
    a.note("x", false, 0)
    assertFalse(a.wanted(peers("x"), WatchTiming.STALE_MS))
    assertTrue(a.wanted(peers("x"), WatchTiming.STALE_MS + 1))
  }

  @Test fun noteReportsWhenAPeerStartsWatching() {
    val a = Audience()
    assertTrue(a.note("x", true, 0))
    assertFalse(a.note("x", true, 3_000))
    assertFalse(a.note("x", false, 4_000))
    assertTrue(a.note("x", true, 5_000))
    assertTrue(a.note("x", true, 20_000))
    a.retain(peers("y"))
    assertTrue("a peer that left starts over", a.note("x", true, 21_000))
  }

  @Test fun viewerSendsOnlyWhileSomeoneSharesAndEveryThreeSeconds() {
    val w = ViewerWatch()
    assertNull(w.due(0))
    w.shown = true
    w.sharing("s", true, 0)
    assertEquals(true, w.due(0))
    assertNull(w.due(500))
    assertEquals(1_000L - 500L, w.nextDelay(500))
    assertEquals("a change is repeated once", true, w.due(1_000))
    assertNull(w.due(3_000))
    w.sharing("s", true, 3_000)
    assertEquals(true, w.due(4_000))
    w.sharing("s", false, 5_000)
    assertNull(w.due(8_000))
    assertFalse(w.hasSharers)
  }

  @Test fun viewerReportsNotWatchingWhenHiddenAndForgetsSilentSharers() {
    val w = ViewerWatch()
    w.shown = true
    w.sharing("s", true, 0)
    assertEquals(true, w.due(0))
    w.visible = false
    assertEquals(false, w.due(100))
    w.visible = true
    assertEquals(true, w.due(200))
    assertNull("no state for ten seconds", w.due(WatchTiming.SHARER_TIMEOUT_MS + 1_000))
    assertFalse(w.hasSharers)
  }

  @Test fun theCodecsTravelWithTheSignalAndAChangeIsSentAtOnce() {
    val w = ViewerWatch()
    w.shown = true
    w.sharing("s", true, 0)
    assertEquals(true, w.due(0))
    assertEquals("{\"on\":true}", w.payload(true))
    w.codecs = listOf("vp8", "\"},x", "vp9")
    assertEquals("{\"on\":true,\"codecs\":[\"vp9\",\"vp8\"]}", w.payload(true))
    assertEquals("sent again for the new codecs", true, w.due(100))
    assertNull(w.due(200))
    w.codecs = emptyList()
    assertEquals("and when they are withdrawn", true, w.due(300))
    assertEquals("{\"on\":false}", w.payload(false))
  }

  @Test fun aNewSharerIsToldImmediately() {
    val w = ViewerWatch()
    w.sharing("s", true, 0)
    assertEquals(false, w.due(0))
    w.sharing("t", true, 100)
    assertEquals(false, w.due(100))
    w.members(peers("t"))
    assertTrue(w.hasSharers)
    w.reset()
    assertFalse(w.hasSharers)
  }
}
