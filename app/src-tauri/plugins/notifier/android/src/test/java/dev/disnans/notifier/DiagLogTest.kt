package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Test

class DiagLogTest {
  @Test fun aLeadingTagBecomesTheScope() {
    assertEquals("notify" to "接続しました", DiagLog.splitTag("[notify] 接続しました"))
    assertEquals("native-call" to "状態=idle [1]", DiagLog.splitTag("[native-call] 状態=idle [1]"))
    assertEquals("disnans" to "タグなし [x]", DiagLog.splitTag("タグなし [x]"))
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
