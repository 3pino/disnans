package dev.disnans.screen

import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 画面の動画の純粋な部分（大きさ・色の変換・いつ作るか・縮小・受信キュー・JSON） */
class ScreenVideoTest {
  @Test fun sizesAreMultiplesOfSixteenWithinTheEncoder() {
    assertEquals(Pair(576, 1280), VideoRules.size(576, 1280, 1.0, 4096, 4096))
    assertEquals(Pair(592, 1280), VideoRules.size(590, 1280, 1.0, 4096, 4096))
    assertEquals(Pair(1280, 720), VideoRules.size(1280, 720, 1.0, 1920, 1088))
    // 横長までの符号化器: 縦長の画面は、高さに合わせて縮める
    val (w, h) = VideoRules.size(576, 1280, 1.0, 1920, 1088)
    assertEquals(Pair(496, 1088), Pair(w, h))
    assertEquals(Pair(288, 640), VideoRules.size(576, 1280, 0.5, 4096, 4096))
    assertEquals(Pair(16, 16), VideoRules.size(2, 2, 0.25, 4096, 4096))
  }

  @Test fun hardwareComesFirstAndSoftwareVp8BeforeVp9() {
    assertEquals(listOf("vp9", "vp8"), VideoRules.order(setOf("vp8", "vp9"), setOf("vp8", "vp9")))
    assertEquals(listOf("vp8", "vp9"), VideoRules.order(setOf("vp8"), setOf("vp8", "vp9")))
    assertEquals(listOf("vp8", "vp9"), VideoRules.order(emptySet(), setOf("vp9", "vp8")))
    assertEquals(emptyList<String>(), VideoRules.order(emptySet(), emptySet()))
  }

  private fun yuv(argb: Int, matrix: String): Triple<Int, Int, Int> {
    val y = ByteArray(4)
    val u = ByteArray(1)
    val v = ByteArray(1)
    VideoRules.argbToI420(IntArray(4) { argb }, 2, 2, matrix, y, u, v)
    assertArrayEquals(ByteArray(4) { y[0] }, y)
    return Triple(y[0].toInt() and 0xff, u[0].toInt() and 0xff, v[0].toInt() and 0xff)
  }

  @Test fun colorsAreLimitedRangeOfTheNamedMatrix() {
    for (m in listOf("smpte170m", "bt709")) {
      assertEquals(Triple(235, 128, 128), yuv(0xffffffff.toInt(), m))
      assertEquals(Triple(16, 128, 128), yuv(0xff000000.toInt(), m))
    }
    assertEquals(Triple(82, 90, 240), yuv(0xffff0000.toInt(), "smpte170m"))
    assertEquals(Triple(63, 102, 240), yuv(0xffff0000.toInt(), "bt709"))
    assertEquals("bt709", VideoRules.matrixForHeight(720))
    assertEquals("smpte170m", VideoRules.matrixForHeight(576))
  }

  @Test fun pixelsLandInRowOrderAndChromaIsTheAverageOfFour() {
    val white = 0xffffffff.toInt()
    val black = 0xff000000.toInt()
    // 4×2: 左の 2×2 は白黒、右の 2×2 は黒
    val pixels = intArrayOf(white, black, black, black, black, white, black, black)
    val y = ByteArray(8)
    val u = ByteArray(2)
    val v = ByteArray(2)
    VideoRules.argbToI420(pixels, 4, 2, "bt709", y, u, v)
    assertEquals(listOf(235, 16, 16, 16, 16, 235, 16, 16), y.map { it.toInt() and 0xff })
    assertEquals(listOf(128, 128), u.map { it.toInt() and 0xff })
    assertEquals(listOf(128, 128), v.map { it.toInt() and 0xff })
  }

  private fun draw(d: VideoDriver, now: Long, busy: Boolean = false): VideoStep = d.next(now, 200, busy)

  @Test fun aChangeIsEncodedThenSharpenedTwiceThenNothing() {
    val d = VideoDriver()
    assertEquals(VideoStep.Idle, draw(d, 0))
    d.changed()
    var now = 0L
    repeat(3) {
      val step = draw(d, now)
      assertTrue("draw $it", step is VideoStep.Draw)
      d.drew(now, false)
      d.output(false)
      now += 200
    }
    assertEquals(VideoStep.Idle, draw(d, now))
  }

  @Test fun drawsKeepTheFrameRateAndWaitWhileBusy() {
    val d = VideoDriver()
    d.changed()
    d.drew(0, false)
    d.output(false)
    d.changed()
    assertEquals(150L, (draw(d, 50) as VideoStep.Wait).ms)
    assertEquals(200L, (draw(d, 500, busy = true) as VideoStep.Wait).ms)
    assertTrue(draw(d, 500) is VideoStep.Draw)
  }

  @Test fun keyFramesAreAtMostOneASecond() {
    val d = VideoDriver()
    d.wantKey()
    assertTrue((draw(d, 0) as VideoStep.Draw).key)
    d.drew(0, true)
    d.output(true)
    repeat(2) {
      d.drew(200L * (it + 1), false)
      d.output(false)
    }
    d.wantKey()
    assertEquals(400L, (draw(d, 600) as VideoStep.Wait).ms)
    assertTrue((draw(d, 1_000) as VideoStep.Draw).key)
  }

  @Test fun anEncoderThatGivesNothingFailsAndIsTriedAgainFirst() {
    val d = VideoDriver()
    d.changed()
    d.drew(0, false)
    d.drew(200, false)
    d.drew(400, false)
    assertEquals(1_000L - 200, (draw(d, 600) as VideoStep.Wait).ms)
    assertTrue("put the picture in again", draw(d, 1_400) is VideoStep.Draw)
    assertEquals(VideoStep.Fail, draw(d, VideoRules.TIMEOUT_MS))
  }

  @Test fun anIgnoredKeyRequestRestartsTheEncoderAndThenGivesUp() {
    val d = VideoDriver()
    var now = 0L
    val seen = ArrayList<VideoStep>()
    d.wantKey()
    repeat(40) {
      when (val step = draw(d, now)) {
        is VideoStep.Draw -> {
          d.drew(now, step.key)
          d.output(false)
          d.changed()
        }
        VideoStep.Restart -> {
          seen.add(step)
          d.restarted()
        }
        VideoStep.Fail -> {
          seen.add(step)
          assertEquals(listOf(VideoStep.Restart, VideoStep.Restart, VideoStep.Fail), seen)
          return
        }
        else -> {}
      }
      now += 600
    }
    throw AssertionError("never gave up: $seen")
  }

  @Test fun tooLargeFramesShrinkThePictureThenGiveUpAndTheSizeComesBack() {
    val s = VideoScale()
    assertEquals(1.0, s.current(0), 0.0)
    assertTrue(s.tooLarge(4 * VideoRules.MAX_FRAME_CHARS, 0))
    assertEquals(0.45, s.current(1), 1e-9)
    s.sent()
    assertTrue(s.tooLarge(100 * VideoRules.MAX_FRAME_CHARS, 10))
    assertEquals(VideoRules.LEAST_SCALE, s.current(11), 1e-9)
    assertTrue(s.tooLarge(2 * VideoRules.MAX_FRAME_CHARS, 20))
    assertFalse(s.tooLarge(2 * VideoRules.MAX_FRAME_CHARS, 30))
    assertEquals(1.0, s.current(20 + VideoRules.FULL_SIZE_RETRY_MS), 0.0)
  }

  @Test fun theInboxKeepsVideosInOrderAndCountsWhatItDrops() {
    val inbox = RelayInbox()
    val videos = (1..6).map { EncodedVideo("vp8", "v$it", false) }
    assertTrue(inbox.offerVideo(videos[0]))
    videos.drop(1).forEach { assertFalse(inbox.offerVideo(it)) }
    inbox.offerVideoFailed("vp9")
    inbox.offerKey(KeyRequest("s", 1, "me"))
    val batch = inbox.take()!!
    assertEquals(listOf("v3", "v4", "v5", "v6"), batch.videos.map { it.data })
    assertEquals(2, batch.droppedVideos)
    assertEquals(listOf("vp9"), batch.failedCodecs)
    assertEquals(listOf(KeyRequest("s", 1, "me")), batch.keys)
    assertEquals(null, inbox.take())
    inbox.close()
    assertFalse(inbox.offerVideo(videos[0]))
  }

  /** 同じ golden を JS（nativeVideoWire.test.ts）でも読み、受け手の組み立てまで確認する */
  @Test fun videoJsonMatchesGolden() {
    val golden = ObjectMapper().readTree(javaClass.getResource("/screen-relay/video-golden-v1.json")!!.readText())
    val chunkChars = golden.get("chunkChars").asInt()
    for (f in golden.get("frames")) {
      val matrix = f.get("matrix").takeIf { !it.isNull }?.asText()
      val video = EncodedVideo(f.get("codec").asText(), f.get("data").asText(), f.get("key").asBoolean(), matrix)
      val want = f.get("chunks").map { it.asText() }
      val got = want.indices.map { RelayWire.videoJson(f.get("f").asLong(), f.get("q").asLong(), video, it, want.size, chunkChars) }
      assertEquals(want, got)
    }
  }
}
