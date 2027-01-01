package dev.disnans.notifier

import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * n=0 と n<0 の区別はポンプの仕様で、テストも合わせる:
 *   n=0  = AudioRecord の stopped 状態 / mute の stopRead() アンブロック → 安全な continue
 *   n<0  = AudioRecord ドライバーエラーコード → fail("record_read")
 */
object NativeCallPumpTest {
    private class FakeRecorder : NativeCallPump.Recorder {
        private sealed class Cmd {
            class Data(val shorts: ShortArray) : Cmd()
            object Zero : Cmd()
            class Err(val code: Int) : Cmd()
        }

        private val q = LinkedBlockingQueue<Cmd>()
        val stopCount = AtomicInteger(0)
        val readCount = AtomicInteger(0)

        fun push(count: Int, value: Short = 0): FakeRecorder {
            q.put(Cmd.Data(ShortArray(count) { value })); return this
        }

        fun push(shorts: ShortArray): FakeRecorder {
            q.put(Cmd.Data(shorts)); return this
        }

        fun pushZero(): FakeRecorder { q.put(Cmd.Zero); return this }
        fun pushError(code: Int = -1): FakeRecorder { q.put(Cmd.Err(code)); return this }

        override fun read(buf: ShortArray, offset: Int, length: Int): Int {
            val cmd = q.poll(2000, TimeUnit.MILLISECONDS) ?: return 0
            return when (cmd) {
                is Cmd.Data -> {
                    val n = minOf(cmd.shorts.size, length)
                    cmd.shorts.copyInto(buf, offset, 0, n)
                    readCount.incrementAndGet()
                    n
                }
                is Cmd.Zero -> 0
                is Cmd.Err  -> cmd.code
            }
        }

        override fun stopRead() {
            stopCount.incrementAndGet()
            q.put(Cmd.Zero)
        }
    }

    private class FakePlayer(
        private val chunkSize: Int = NativePcm.FRAME,
        private val onWrite: (() -> Unit)? = null,
    ) : NativeCallPump.Player {
        private val written = ArrayList<Short>()
        val stopCount = AtomicInteger(0)
        val flushCount = AtomicInteger(0)
        private var errorAfter = Int.MAX_VALUE
        private val writeCallCount = AtomicInteger(0)

        fun writtenSamples(): List<Short> = synchronized(written) { written.toList() }
        fun setErrorAfter(n: Int) { errorAfter = n }

        override fun write(buf: ShortArray, offset: Int, length: Int): Int {
            if (writeCallCount.incrementAndGet() > errorAfter) return -1
            val n = minOf(chunkSize, length)
            synchronized(written) { for (i in 0 until n) written.add(buf[offset + i]) }
            onWrite?.invoke()
            return n
        }
        override fun flush() { flushCount.incrementAndGet() }
        override fun stop()  { stopCount.incrementAndGet() }
    }

    private fun makePump(
        recorder: FakeRecorder,
        player: FakePlayer,
        sent: ArrayList<Pair<Long, ByteArray>> = ArrayList(),
        onSent: (() -> Unit)? = null,
        failures: ArrayList<String> = ArrayList(),
        onFail: (() -> Unit)? = null,
    ) = NativeCallPump(
        recorder = recorder,
        player = player,
        sender  = { seq, pcm -> synchronized(sent) { sent.add(seq to pcm) }; onSent?.invoke() },
        onFailure = { code -> synchronized(failures) { failures.add(code) }; onFail?.invoke() },
    )

    private fun startCapture(pump: NativeCallPump): Thread =
        Thread({ pump.captureLoop { System.currentTimeMillis() } }, "test-capture")
            .also { it.isDaemon = true; it.start() }

    /** 無音のゲート（SILENCE_RMS）を通る大きさ */
    private fun loudFrame(value: Short = 30_000) = ShortArray(NativePcm.FRAME) { value }

    private fun waitFor(timeoutMs: Long = 5000, cond: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!cond() && System.currentTimeMillis() < deadline) Thread.sleep(5)
        return cond()
    }

    /** value=1 は無音のゲートに止められる（captureGated=1） */
    fun testPartialReads() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val pump = makePump(rec, player)
        pump.markRunning()

        rec.push(100, 1).push(300, 1).push(400, 1)

        val t = startCapture(pump)

        Check.that(waitFor { pump.metrics().captureFramed >= 1 }) { "captureFramed should reach 1" }
        pump.stop()
        t.join(2000)
        Check.that(!t.isAlive) { "thread should exit after stop" }

        val m = pump.metrics()
        Check.that(m.captureReads >= 3) { "captureReads >= 3, got ${m.captureReads}" }
        Check.eq(800L, m.captureSamples, "captureSamples")
        Check.eq(1L,   m.captureFramed,  "captureFramed")
        Check.eq(1L,   m.captureGated,   "captureGated (quiet samples are gated)")
        println("  PASS: partialReads")
    }

    fun testFrameSent() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val sentLatch = CountDownLatch(1)
        val sent = ArrayList<Pair<Long, ByteArray>>()
        val pump = makePump(rec, player, sent = sent, onSent = { sentLatch.countDown() })
        pump.markRunning()

        rec.push(loudFrame())

        val t = startCapture(pump)
        val frameSent = sentLatch.await(5, TimeUnit.SECONDS)
        pump.stop()
        t.join(2000)

        Check.that(frameSent) { "frame should have been sent (latch not triggered)" }
        val m = pump.metrics()
        Check.eq(1L, m.captureFramed,       "captureFramed")
        Check.eq(0L, m.captureGated,        "captureGated")
        Check.eq(1L, m.captureSendAttempts, "captureSendAttempts")
        synchronized(sent) {
            Check.eq(1, sent.size, "sent frames")
            Check.eq(0L, sent[0].first, "seq")
            Check.eq(NativePcm.FRAME * 2, sent[0].second.size, "frame bytes (1600)")
        }
        println("  PASS: frameSent")
    }

    fun testZeroReadNoSpin() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val pump = makePump(rec, player)
        pump.markRunning()

        rec.pushZero()

        val t = startCapture(pump)
        // スレッドが再び read に入るのを少し待つ
        Thread.sleep(50)
        pump.stop()
        t.join(2000)
        Check.that(!t.isAlive) { "thread should exit after stop" }
        println("  PASS: zeroReadNoSpin")
    }

    fun testStopUnblocksRead() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val readStarted = CountDownLatch(1)

        val pump = NativeCallPump(
            recorder = object : NativeCallPump.Recorder {
                override fun read(buf: ShortArray, offset: Int, length: Int): Int {
                    readStarted.countDown()
                    return rec.read(buf, offset, length)
                }
                override fun stopRead() = rec.stopRead()
            },
            player = player,
            sender = { _, _ -> },
            onFailure = { },
        )
        pump.markRunning()

        val t = startCapture(pump)
        Check.that(readStarted.await(3, TimeUnit.SECONDS)) { "read should have been called" }
        pump.stop()
        t.join(2000)
        Check.that(!t.isAlive) { "thread should exit after stop()" }
        Check.that(rec.stopCount.get() >= 1) { "stopRead should be called at least once" }
        println("  PASS: stopUnblocksRead")
    }

    /** n=0 が capture=true のときに消費されても fail しないことも確認する */
    fun testMuteUnmute() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val sentLatch = CountDownLatch(1)
        val sent = ArrayList<Pair<Long, ByteArray>>()
        val pump = makePump(rec, player, sent = sent, onSent = { sentLatch.countDown() })
        pump.markRunning()

        val t = startCapture(pump)

        // ミュート（stopRead で n=0 がキューに入り、read をアンブロック）
        pump.setCapture(false)
        rec.push(loudFrame())
        // スレッドが captureLock.wait() に入るのを待つ
        Thread.sleep(50)
        synchronized(sent) {
            Check.that(sent.isEmpty()) { "should not send while muted, got ${sent.size}" }
        }

        pump.setCapture(true)
        // アンミュート後は明示的に大きなサンプルを追加（最初の push は muted で消費されるかもしれない）
        rec.push(loudFrame())

        val ok = sentLatch.await(5, TimeUnit.SECONDS)
        pump.stop()
        t.join(2000)

        Check.that(ok) { "should have sent a frame after unmute (latch not triggered)" }
        synchronized(sent) {
            Check.that(sent.isNotEmpty()) { "sent should not be empty after unmute" }
        }
        println("  PASS: muteUnmute")
    }

    fun testNoSenderAfterStop() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val sent = ArrayList<Pair<Long, ByteArray>>()
        val stoppedLatch = CountDownLatch(1)

        val pump = NativeCallPump(
            recorder = object : NativeCallPump.Recorder {
                override fun read(buf: ShortArray, offset: Int, length: Int): Int {
                    stoppedLatch.await()
                    return 0
                }
                override fun stopRead() { stoppedLatch.countDown() }
            },
            player = player,
            sender = { seq, pcm -> synchronized(sent) { sent.add(seq to pcm) } },
            onFailure = { },
        )
        pump.markRunning()
        val t = startCapture(pump)

        // read がブロック中になるまで少し待ってから stop
        Thread.sleep(20)
        pump.stop()
        t.join(2000)
        Check.that(!t.isAlive) { "captureLoop should exit after stop" }

        rec.push(loudFrame())
        Thread.sleep(30)
        synchronized(sent) {
            Check.that(sent.isEmpty()) { "should not send after stop, got ${sent.size}" }
        }
        println("  PASS: noSenderAfterStop")
    }

    fun testFailureOnce() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        player.setErrorAfter(1)
        val failures = ArrayList<String>()
        val failLatch = CountDownLatch(1)
        val pump = makePump(rec, player, failures = failures, onFail = { failLatch.countDown() })
        pump.markRunning()

        val mixer = NativeMixer()
        val tCap  = startCapture(pump)
        val tPlay = Thread({ pump.playLoop(mixer) }, "test-play").also { it.isDaemon = true; it.start() }

        Check.that(failLatch.await(5, TimeUnit.SECONDS)) { "onFailure should be called" }
        pump.stop()
        tCap.join(2000); tPlay.join(2000)

        synchronized(failures) {
            Check.eq(1, failures.size, "onFailure should be called exactly once, got $failures")
        }
        println("  PASS: failureOnce")
    }

    fun testPlayerStopOnce() {
        val rec = FakeRecorder()
        val writtenLatch = CountDownLatch(1)
        val player = FakePlayer(onWrite = { writtenLatch.countDown() })
        val pump = makePump(rec, player)
        pump.markRunning()

        val t = Thread({ pump.playLoop(NativeMixer()) }, "test-play").also { it.isDaemon = true; it.start() }
        Check.that(writtenLatch.await(5, TimeUnit.SECONDS)) { "player should have written at least 1 frame" }
        pump.stop()
        t.join(2000)

        Check.eq(1, player.stopCount.get(),  "player.stop() called once")
        Check.eq(1, player.flushCount.get(), "player.flush() called once")
        println("  PASS: playerStopOnce")
    }

    fun testDoubleStartRejected() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val pump = makePump(rec, player)
        pump.markRunning()
        var threw = false
        try { pump.markRunning() } catch (_: IllegalArgumentException) { threw = true }
        Check.that(threw) { "second markRunning() should throw IllegalArgumentException" }
        pump.stop()
        println("  PASS: doubleStartRejected")
    }

    fun testPartialWrite() {
        val rec = FakeRecorder()
        val writtenLatch = CountDownLatch(NativePcm.FRAME / 100)
        val player = object : NativeCallPump.Player {
            private val written = ArrayList<Short>()
            val stopCount = AtomicInteger(0)
            val flushCount = AtomicInteger(0)
            private val writeCallCount = AtomicInteger(0)
            fun writtenSamples() = synchronized(written) { written.toList() }
            override fun write(buf: ShortArray, offset: Int, length: Int): Int {
                val n = minOf(100, length)
                synchronized(written) { for (i in 0 until n) written.add(buf[offset + i]) }
                writtenLatch.countDown()
                return n
            }
            override fun flush() { flushCount.incrementAndGet() }
            override fun stop()  { stopCount.incrementAndGet() }
        }
        val pump = NativeCallPump(
            recorder = rec, player = player,
            sender = { _, _ -> }, onFailure = { },
        )
        pump.markRunning()
        val t = Thread({ pump.playLoop(NativeMixer()) }, "test-play").also { it.isDaemon = true; it.start() }

        Check.that(writtenLatch.await(5, TimeUnit.SECONDS)) { "all partial writes should complete" }
        pump.stop()
        t.join(2000)

        val ws = player.writtenSamples()
        // stop はフレーム境界で止まるとは限らないため ws.size の割り算は確認しない
        Check.that(ws.size >= NativePcm.FRAME) { "at least FRAME samples should be written, got ${ws.size}" }
        Check.that(pump.metrics().playPartial > 0) { "partial writes should be counted" }
        println("  PASS: partialWrite")
    }

    fun testPlayerWriteError() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        player.setErrorAfter(2)
        val failures = ArrayList<String>()
        val failLatch = CountDownLatch(1)
        val pump = makePump(rec, player, failures = failures, onFail = { failLatch.countDown() })
        pump.markRunning()

        val t = Thread({ pump.playLoop(NativeMixer()) }, "test-play").also { it.isDaemon = true; it.start() }
        Check.that(failLatch.await(5, TimeUnit.SECONDS)) { "onFailure should be triggered by write error" }
        pump.stop()
        t.join(2000)
        Check.that(!t.isAlive) { "playLoop should exit on error" }
        Check.eq(1, failures.size, "should fail exactly once")
        Check.eq("track_write", failures[0], "failure code")
        println("  PASS: playerWriteError")
    }

    fun testRecordReadError() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val failures = ArrayList<String>()
        val failLatch = CountDownLatch(1)
        val pump = makePump(rec, player, failures = failures, onFail = { failLatch.countDown() })
        pump.markRunning()

        rec.pushError(-1)

        val t = startCapture(pump)
        Check.that(failLatch.await(5, TimeUnit.SECONDS)) { "onFailure should be triggered by read error" }
        pump.stop()
        t.join(2000)
        Check.eq(1, failures.size, "should fail exactly once")
        Check.eq("record_read", failures[0], "failure code")
        println("  PASS: recordReadError")
    }

    fun testMetrics() {
        val rec = FakeRecorder()
        val player = FakePlayer()
        val twoFramesSentLatch = CountDownLatch(2)
        val sent = ArrayList<Pair<Long, ByteArray>>()
        val pump = makePump(rec, player, sent = sent, onSent = { twoFramesSentLatch.countDown() })
        pump.markRunning()

        rec.push(loudFrame()).push(loudFrame())

        val t = startCapture(pump)
        Check.that(twoFramesSentLatch.await(5, TimeUnit.SECONDS)) { "two frames should be sent" }
        pump.stop()
        t.join(2000)

        val m = pump.metrics()
        Check.eq(2L, m.captureReads,           "captureReads")
        Check.eq(NativePcm.FRAME * 2L, m.captureSamples, "captureSamples")
        Check.eq(2L, m.captureFramed,          "captureFramed")
        Check.eq(0L, m.captureGated,           "captureGated")
        Check.eq(2L, m.captureSendAttempts,    "captureSendAttempts")
        synchronized(sent) { Check.eq(2, sent.size, "sent.size") }
        println("  PASS: metrics")
    }

    fun run() {
        println("NativeCallPumpTest:")
        testPartialReads()
        testFrameSent()
        testZeroReadNoSpin()
        testStopUnblocksRead()
        testMuteUnmute()
        testNoSenderAfterStop()
        testFailureOnce()
        testPlayerStopOnce()
        testDoubleStartRejected()
        testPartialWrite()
        testPlayerWriteError()
        testRecordReadError()
        testMetrics()
        println("NativeCallPumpTest: all ${Check.count} checks passed")
    }
}

fun main() = NativeCallPumpTest.run()
