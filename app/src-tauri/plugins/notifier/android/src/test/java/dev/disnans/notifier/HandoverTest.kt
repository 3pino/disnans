package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Test

class HandoverTest {
  private val handover = Handover<String>()
  private val got = ArrayList<List<String>>()
  private val late = ArrayList<List<String>>()

  private fun take() = handover.take(first = { got.add(it) }, later = { late.add(it) })

  @Test fun whatIsThereIsTakenOnce() {
    handover.add("photo")
    take()
    assertEquals(listOf(listOf("photo")), got)
    take()
    assertEquals(listOf(listOf("photo"), emptyList()), got)
  }

  @Test fun whatArrivesAfterThePageTookIsSentToIt() {
    take()
    handover.add("photo")
    assertEquals(listOf(emptyList<String>()), got)
    assertEquals(listOf(listOf("photo")), late)
  }

  @Test fun whatArrivesForAPageThatIsGoneWaitsForTheNextOne() {
    take()
    handover.pageGone()
    handover.add("photo")
    assertEquals(emptyList<List<String>>(), late)
    take()
    assertEquals(listOf(emptyList(), listOf("photo")), got)
  }

  @Test fun takingWaitsForFilesStillBeingCopied() {
    handover.expect()
    handover.expect()
    take()
    handover.deliver("first")
    assertEquals(emptyList<List<String>>(), got)
    // A copy that failed leaves nothing, and does not keep the page waiting
    handover.deliver(null)
    assertEquals(listOf(listOf("first")), got)
    assertEquals(emptyList<List<String>>(), late)
  }
}
