package dev.disnans.notifier

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.file.Files

class DndRulesTest {
  @Test
  fun ignoresInProcessAndTextOnlyDrags() {
    assertTrue(DndRules.shouldIgnoreDragStart(hasLocalState = true))
    assertTrue(DndRules.shouldIgnoreDragStart(false, listOf("text/plain")))
    assertTrue(DndRules.shouldIgnoreDragStart(false, listOf("text/html", "TEXT/PLAIN")))
    assertFalse(DndRules.shouldIgnoreDragStart(false, listOf("image/png")))
    assertFalse(DndRules.shouldIgnoreDragStart(false, listOf("text/plain", "image/png")))
    assertFalse(DndRules.shouldIgnoreDragStart(hasLocalState = false))
  }

  @Test
  fun dragEventGateReturnsFalseUntilEndedForIgnoredDrag() {
    val gate = DndRules.DragEventGate()
    assertFalse(gate.onStarted(ignored = true))
    assertFalse(gate.shouldProcess(isEnded = false)) // ENTERED
    assertFalse(gate.shouldProcess(isEnded = false)) // LOCATION
    assertFalse(gate.shouldProcess(isEnded = false)) // DROP
    assertFalse(gate.shouldProcess(isEnded = false)) // EXITED
    assertFalse(gate.shouldProcess(isEnded = true))  // ENDED

    assertTrue(gate.onStarted(ignored = false))
    assertTrue(gate.shouldProcess(isEnded = false)) // ENTERED
    assertTrue(gate.shouldProcess(isEnded = false)) // LOCATION
    assertTrue(gate.shouldProcess(isEnded = false)) // DROP
    assertTrue(gate.shouldProcess(isEnded = true))  // ENDED
    assertFalse(gate.shouldProcess(isEnded = false))
  }

  @Test
  fun acceptsOnlyOtherAppContentUris() {
    val own = "dev.disnans.app"
    assertTrue(DndRules.isSafeIncomingUri("content", "dev.fixplor.app.fileprovider", null, own))
    assertFalse(DndRules.isSafeIncomingUri("file", "", null, own))
    assertFalse(DndRules.isSafeIncomingUri("content", "dev.disnans.app.fileprovider", null, own))
    assertFalse(DndRules.isSafeIncomingUri("content", "DEV.DISNANS.APP.fileprovider", null, own))
    assertFalse(DndRules.isSafeIncomingUri("content", "dev.disnans.app", null, own))
    assertFalse(DndRules.isSafeIncomingUri("content", "com.example.provider", "user", own))
    assertFalse(DndRules.isSafeIncomingUri("content", "", null, own))
  }

  @Test
  fun jailsOutgoingFilesToDndOutRoot() {
    assertTrue(DndRules.isSafeOutgoingFile("/data/user/0/dev.disnans.app/cache/dnd-out/abc/file.png", "/data/user/0/dev.disnans.app/cache/dnd-out"))
    assertFalse(DndRules.isSafeOutgoingFile("/data/user/0/dev.disnans.app/cache/dnd-out-evil/file.png", "/data/user/0/dev.disnans.app/cache/dnd-out"))
    assertFalse(DndRules.isSafeOutgoingFile("/data/user/0/dev.disnans.app/files/secret.json", "/data/user/0/dev.disnans.app/cache/dnd-out"))
    assertFalse(DndRules.isSafeOutgoingFile("/data/user/0/dev.disnans.app/cache/dnd-out", "/data/user/0/dev.disnans.app/cache/dnd-out"))
  }

  @Test
  fun sanitizesUntrustedFileNames() {
    assertEquals("secret.txt", DndRules.sanitizeFileName("../../etc/secret.txt"))
    assertEquals("c.png", DndRules.sanitizeFileName("a\\b\\c.png"))
    assertEquals("a_b.txt", DndRules.sanitizeFileName("a:b\u0000.txt"))
    assertEquals("shared", DndRules.sanitizeFileName(".."))
    assertEquals("shared.png", DndRules.sanitizeFileName("", "png"))
    val longName = "a".repeat(300) + ".png"
    val truncated = DndRules.sanitizeFileName(longName)
    assertTrue(truncated.endsWith(".png"))
    assertTrue(truncated.toByteArray(Charsets.UTF_8).size <= DndRules.MAX_NAME_BYTES)
  }

  @Test
  fun streamsWithinBoundsAndRejectsOverflow() {
    val src = ByteArray(10_000) { (it % 199).toByte() }
    val out = ByteArrayOutputStream()
    assertEquals(10_000L, DndRules.copyStreamBounded(ByteArrayInputStream(src), out, maxBytes = 10_000L, bufferSize = 1024))
    assertArrayEquals(src, out.toByteArray())

    val tooBig = try {
      DndRules.copyStreamBounded(ByteArrayInputStream(src), ByteArrayOutputStream(), maxBytes = 9_999L, bufferSize = 1024)
      false
    } catch (_: DndRules.DropLimitException) {
      true
    }
    assertTrue(tooBig)
  }

  @Test
  fun deduplicatesMimeTypesAndConvertsCssPx() {
    assertArrayEquals(arrayOf("image/png", "text/plain"), DndRules.mimeTypesFor(listOf("image/png", "", "text/plain", "image/png")))
    assertArrayEquals(arrayOf("*/*"), DndRules.mimeTypesFor(emptyList()))
    val txtOutgoing = DndRules.outgoingMimeTypesFor(listOf("text/plain"))
    assertArrayEquals(arrayOf("text/plain", "text/uri-list"), txtOutgoing)
    assertFalse(DndRules.shouldIgnoreDragStart(false, txtOutgoing.toList()))
    assertArrayEquals(arrayOf("text/html", "text/uri-list"), DndRules.outgoingMimeTypesFor(listOf("text/html")))
    assertArrayEquals(arrayOf("TEXT/URI-LIST"), DndRules.outgoingMimeTypesFor(listOf("TEXT/URI-LIST")))
    assertArrayEquals(arrayOf("*/*", "text/uri-list"), DndRules.outgoingMimeTypesFor(emptyList()))
    assertEquals(50, DndRules.MAX_DROP_FILES)
    assertEquals(200L * 1024 * 1024, DndRules.MAX_DROP_TOTAL_BYTES)
    assertEquals(50f, DndRules.toCssPx(100f, 2f), 0.001f)
    assertEquals(100f, DndRules.toCssPx(100f, 0f), 0.001f)
  }

  @Test
  fun cleansUpStaleCacheDirs() {
    val root = Files.createTempDirectory("disnans-dnd-test").toFile()
    try {
      val oldDir = root.resolve("old").apply { mkdirs(); resolve("a.png").writeText("x"); setLastModified(1000L) }
      val newDir = root.resolve("new").apply { mkdirs(); resolve("b.png").writeText("y"); setLastModified(5000L) }
      DndRules.cleanupStaleDirs(root, maxAgeMs = 2000L, nowMs = 6000L)
      assertFalse(oldDir.exists())
      assertTrue(newDir.exists())
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun classifiesOwnDragSeparatelyAndClaimsDropOnce() {
    assertEquals(
      DndRules.DragDecision.OWN_DRAG,
      DndRules.classifyDragStart(isOwnDrag = true, hasLocalState = true, mimeTypes = listOf("image/png", "text/uri-list")),
    )
    assertEquals(
      DndRules.DragDecision.IGNORE_TO_WEBVIEW,
      DndRules.classifyDragStart(isOwnDrag = false, hasLocalState = true, mimeTypes = listOf("image/png")),
    )
    assertEquals(
      DndRules.DragDecision.IGNORE_TO_WEBVIEW,
      DndRules.classifyDragStart(isOwnDrag = false, hasLocalState = false, mimeTypes = listOf("text/plain")),
    )
    assertEquals(
      DndRules.DragDecision.EXTERNAL_ACCEPT,
      DndRules.classifyDragStart(isOwnDrag = false, hasLocalState = false, mimeTypes = listOf("image/png", "text/uri-list")),
    )

    val gate = DndRules.DragEventGate()
    assertTrue(gate.onStarted(DndRules.DragDecision.OWN_DRAG))
    assertEquals(DndRules.DragDecision.OWN_DRAG, gate.consume(isEnded = false))
    assertEquals(DndRules.DragDecision.OWN_DRAG, gate.consume(isEnded = true))
    assertEquals(DndRules.DragDecision.IGNORE_TO_WEBVIEW, gate.consume(isEnded = false))

    val token = DndRules.OwnDragToken("")
    assertTrue(token.tryClaim())
    assertFalse(token.tryClaim())

    // Tracks movement from first CSS position, including drag-away-and-back gestures.
    val still = DndRules.OwnDragToken("")
    still.recordPosition(100f, 200f)
    still.recordPosition(104f, 203f)
    still.recordPosition(100f, 200f)
    assertFalse(still.moved)

    val movedBack = DndRules.OwnDragToken("")
    movedBack.recordPosition(100f, 200f)
    movedBack.recordPosition(Float.NaN, 200f)
    movedBack.recordPosition(115f, 200f)
    movedBack.recordPosition(100f, 200f)
    assertTrue(movedBack.moved)
    assertFalse(movedBack.rotated)

    // Rotation resets origin and moved so the jump never counts as moved,
    // while moving past the threshold after rotation DOES count as moved.
    val rotatedJump = DndRules.OwnDragToken("", initialRotation = 0)
    rotatedJump.recordPosition(100f, 200f)
    rotatedJump.recordRotation(1)
    rotatedJump.recordPosition(350f, 120f)
    assertTrue(rotatedJump.rotated)
    assertFalse(rotatedJump.moved)
    rotatedJump.recordPosition(355f, 122f)
    assertFalse(rotatedJump.moved)
    rotatedJump.recordPosition(380f, 120f)
    assertTrue(rotatedJump.moved)

    val movedThenRotated = DndRules.OwnDragToken("", initialRotation = 0)
    movedThenRotated.recordPosition(100f, 200f)
    movedThenRotated.recordPosition(160f, 200f)
    assertTrue(movedThenRotated.moved)
    movedThenRotated.recordRotation(2)
    assertTrue(movedThenRotated.rotated)
    assertFalse(movedThenRotated.moved)
    movedThenRotated.recordPosition(160f, 200f)
    assertFalse(movedThenRotated.moved)
    movedThenRotated.recordPosition(190f, 200f)
    assertTrue(movedThenRotated.moved)

    val sameRot = DndRules.OwnDragToken("")
    sameRot.recordRotation(0)
    sameRot.recordRotation(0)
    sameRot.recordPosition(100f, 200f)
    sameRot.recordPosition(120f, 200f)
    assertFalse(sameRot.rotated)
    assertTrue(sameRot.moved)
  }
}
