package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class DiagLogTest {
  @get:Rule val temp = TemporaryFolder()

  @Test
  fun copiesTheOldLogOnceAndKeepsIt() {
    val files = temp.newFolder("files")
    val old = File(files, "diag").apply { mkdirs() }
    File(old, "diag.1.log").writeText("older\n")
    File(old, "diag.log").writeText("old\n")

    val dir = DiagLog.prepare(files)

    assertEquals(File(files, "3pino-works/disnans/logs/diag"), dir)
    assertEquals("older\n", File(dir, "diag.1.log").readText())
    assertEquals("old\n", File(dir, "diag.log").readText())
    assertEquals("old\n", File(old, "diag.log").readText())

    // A cleared log does not come back on the next start
    File(dir, "diag.log").delete()
    assertEquals(dir, DiagLog.prepare(files))
    assertFalse(File(dir, "diag.log").exists())
  }

  @Test
  fun aFreshInstallStartsEmpty() {
    val files = temp.newFolder("files")
    val dir = DiagLog.prepare(files)
    assertEquals(0, dir.list()!!.size)
    assertFalse(File(files, "diag").exists())
  }

  @Test
  fun retriesACopyThatStoppedHalfway() {
    val files = temp.newFolder("files")
    val old = File(files, "diag").apply { mkdirs() }
    File(old, "diag.log").writeText("old\n")
    val left = File(files, "3pino-works/disnans/logs/diag.moving").apply { mkdirs() }
    File(left, "diag.log").writeText("half")

    val dir = DiagLog.prepare(files)

    assertEquals("old\n", File(dir, "diag.log").readText())
    assertFalse(left.exists())
  }
}
