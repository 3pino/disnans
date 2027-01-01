package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HandoverTest {
  @Test fun whatIsThereIsTakenOnce() {
    val handover = Handover<String>()
    handover.add("photo")
    var got: List<String>? = null
    handover.take { got = it }
    assertEquals(listOf("photo"), got)
    handover.take { got = it }
    assertEquals(emptyList<String>(), got)
  }

  @Test fun takingWaitsForFilesStillBeingCopied() {
    val handover = Handover<String>()
    handover.expect()
    handover.expect()
    var got: List<String>? = null
    handover.take { got = it }
    handover.deliver("first")
    assertNull(got)
    // A copy that failed leaves nothing, and does not keep the page waiting
    handover.deliver(null)
    assertEquals(listOf("first"), got)
  }
}
