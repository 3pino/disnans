package dev.disnans.notifier

import dev.threepino.diag.NativeLog
import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DiagLogTest {
  @Test fun aLeadingTagBecomesTheScope() {
    assertEquals("notify" to "接続しました", DiagLog.splitTag("[notify] 接続しました"))
    assertEquals("native-call" to "状態=idle [1]", DiagLog.splitTag("[native-call] 状態=idle [1]"))
    assertEquals("disnans" to "タグなし [x]", DiagLog.splitTag("タグなし [x]"))
  }

  @Test fun linesAboutAChangeOfStateAreNumbered() {
    val first = DiagLog.numbered("[notify] connected")
    val second = DiagLog.numbered("[notify] connected")
    assertEquals("[notify] connected", first.substringBeforeLast(" #"))
    assertEquals(first.substringAfterLast('#').toLong() + 1, second.substringAfterLast('#').toLong())
  }

  @Test fun exceptionMessagesAreWrittenOnlyWhereTheCallerAllowsThem() {
    val dir = Files.createTempDirectory("diag").toFile()
    NativeLog.initDir(dir)
    DiagLog.w("[test] could not read", IllegalStateException("quoted draft"))
    DiagLog.w("[test] could not reach", IOException("host unreachable"), includeErrorMessage = true)
    DiagLog.drain()
    val log = File(dir, "native.log").readText()
    assertTrue(log, log.contains("could not read: IllegalStateException"))
    assertFalse(log, log.contains("quoted draft"))
    assertTrue(log, log.contains("host unreachable"))
  }

  @Test fun serverAddressesAreLoggedWithoutUserAndQuery() {
    assertEquals(
      "http://host.example:8100/disnans",
      DiagLog.safeUrl("http://user:secret@host.example:8100/disnans?token=abc#x"),
    )
    assertEquals("ws://100.64.0.1:8100/disnans/ws", DiagLog.safeUrl("ws://100.64.0.1:8100/disnans/ws"))
    assertEquals("(url)", DiagLog.safeUrl("not a url"))
    assertEquals("(url)", DiagLog.safeUrl("mailto:someone@example.com"))
  }
}
