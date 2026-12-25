package dev.disnans.notifier

import java.net.ConnectException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectFailuresTest {
  @Test fun onlyNetworkErrorsKeepTheirMessage() {
    val failures = ConnectFailures()
    val network = failures.record(null, ConnectException("Failed to connect to /100.64.0.1:8100"))!!
    assertEquals("[notify] could not connect (failure 1): HTTP - ConnectException: Failed to connect to /100.64.0.1:8100", network.text)
    assertNull(network.error)
    val other = IllegalStateException("quoted draft")
    val line = failures.record(500, other)!!
    assertEquals("[notify] could not connect (failure 2): HTTP 500 IllegalStateException", line.text)
    // Attached for its stack: DiagLog leaves the message out
    assertSame(other, line.error)
  }

  @Test fun retriesAreNotAllWritten() {
    val failures = ConnectFailures()
    val written = (1..90).filter { failures.record(null, ConnectException("refused")) != null }
    assertEquals(listOf(1, 30, 60, 90), written)

    failures.reset()
    repeat(ConnectFailures.LOG_ALL) { failures.record(null, ConnectException("refused")) }
    assertTrue(failures.logsAttempt())
    failures.record(null, ConnectException("refused"))
    assertFalse(failures.logsAttempt())
    failures.reset()
    assertTrue(failures.logsAttempt())
  }
}
