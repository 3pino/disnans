package dev.disnans.screen

import android.graphics.Bitmap
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler

/** このデバイスで画面の動画（VP9 / VP8）を作れる符号化器 */
object ScreenEncoders {
  class Choice(val codec: String, val name: String, val maxWidth: Int, val maxHeight: Int, val vbr: Boolean)

  private val choices: List<Choice> by lazy { runCatching { find() }.getOrDefault(emptyList()) }

  /** 使う順（[VideoRules.order]）。空なら画像で送る */
  val codecs: List<String> get() = choices.map { it.codec }

  fun choice(codec: String): Choice? = choices.firstOrNull { it.codec == codec }

  fun mime(codec: String): String = if (codec == "vp9") MediaFormat.MIMETYPE_VIDEO_VP9 else MediaFormat.MIMETYPE_VIDEO_VP8

  private fun find(): List<Choice> {
    val hardware = HashMap<String, Choice>()
    val software = HashMap<String, Choice>()
    for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
      if (!info.isEncoder) continue
      for (codec in VideoRules.CODECS) {
        val mime = mime(codec)
        if (info.supportedTypes.none { it.equals(mime, ignoreCase = true) }) continue
        val caps = runCatching { info.getCapabilitiesForType(mime) }.getOrNull() ?: continue
        if (MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible !in caps.colorFormats) continue
        val video = caps.videoCapabilities ?: continue
        val vbr = caps.encoderCapabilities?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR) == true
        val found = if (isHardware(info)) hardware else software
        found.getOrPut(codec) { Choice(codec, info.name, video.supportedWidths.upper, video.supportedHeights.upper, vbr) }
      }
    }
    return VideoRules.order(hardware.keys, software.keys).mapNotNull { hardware[it] ?: software[it] }
  }

  private fun isHardware(info: MediaCodecInfo): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      info.isHardwareAccelerated
    } else {
      !info.name.startsWith("OMX.google.") && !info.name.startsWith("c2.android.")
    }
}

/**
 * 動画の符号化器 1 つ（1 つの方式と大きさ）。作る・使う・閉じる・コールバックは、取得のスレッドだけ。
 * 入力は自分で YUV にする（色の変換を、受け手に伝える matrix と同じにするため）。閉じた後のコールバックは捨てる。
 */
class ScreenVideoEncoder(
  choice: ScreenEncoders.Choice,
  val width: Int,
  val height: Int,
  bitrate: Int,
  fps: Int,
  handler: Handler,
  private val inputReady: () -> Unit,
  private val packetReady: (ScreenVideoEncoder, ByteArray, Boolean) -> Unit,
  private val broken: (ScreenVideoEncoder, String) -> Unit,
) {
  val codec = choice.codec
  val matrix = VideoRules.matrixForHeight(height)
  /** 1 枚でも入れた */
  var used = false
    private set
  private var closed = false
  private val inputs = ArrayDeque<Int>()
  private val pixels = IntArray(width * height)
  private val y = ByteArray(width * height)
  private val u = ByteArray(width * height / 4)
  private val v = ByteArray(width * height / 4)
  private val media = MediaCodec.createByCodecName(choice.name)

  val hasInput: Boolean get() = inputs.isNotEmpty()

  init {
    try {
      media.setCallback(object : MediaCodec.Callback() {
        override fun onInputBufferAvailable(mc: MediaCodec, index: Int) {
          if (closed) return
          inputs.addLast(index)
          inputReady()
        }

        override fun onOutputBufferAvailable(mc: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
          if (closed) return
          var data: ByteArray? = null
          try {
            val buffer = media.getOutputBuffer(index)
            // 符号化器の設定（CODEC_CONFIG）は、映像の 1 枚ではない
            if (buffer != null && info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
              // java.nio.Buffer のメソッドを呼ぶ（ByteBuffer を返す新しい形は、古い Android に無い）
              (buffer as java.nio.Buffer).limit(info.offset + info.size)
              (buffer as java.nio.Buffer).position(info.offset)
              data = ByteArray(info.size).also { buffer.get(it) }
            }
            media.releaseOutputBuffer(index, false)
          } catch (e: Exception) {
            broken(this@ScreenVideoEncoder, "output ${e.javaClass.simpleName}")
            return
          }
          data?.let { packetReady(this@ScreenVideoEncoder, it, info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0) }
        }

        override fun onOutputFormatChanged(mc: MediaCodec, format: MediaFormat) {}

        override fun onError(mc: MediaCodec, e: MediaCodec.CodecException) {
          if (!closed) broken(this@ScreenVideoEncoder, "codec ${e.diagnosticInfo}")
        }
      }, handler)
      media.configure(format(choice, bitrate, fps), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      media.start()
    } catch (e: Exception) {
      closed = true
      runCatching { media.release() }
      throw e
    }
  }

  private fun format(choice: ScreenEncoders.Choice, bitrate: Int, fps: Int) =
    MediaFormat.createVideoFormat(ScreenEncoders.mime(codec), width, height).apply {
      setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
      setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
      setInteger(MediaFormat.KEY_FRAME_RATE, fps)
      // キーフレームは頼まれたときだけ（定期には入れない）
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 3600)
      if (choice.vbr) setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
      setInteger(MediaFormat.KEY_PRIORITY, 0)
      setInteger(MediaFormat.KEY_COLOR_STANDARD, if (matrix == "bt709") MediaFormat.COLOR_STANDARD_BT709 else MediaFormat.COLOR_STANDARD_BT601_NTSC)
      setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
      setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO)
    }

  /** いまの画面を 1 枚入れる（[hasInput] のときだけ呼ぶ）。失敗は例外 */
  fun encode(picture: Bitmap, key: Boolean, ptsUs: Long) {
    val index = inputs.removeFirst()
    val sized = if (picture.width == width && picture.height == height) picture else Bitmap.createScaledBitmap(picture, width, height, true)
    try {
      sized.getPixels(pixels, 0, width, 0, 0, width, height)
    } finally {
      if (sized !== picture) sized.recycle()
    }
    VideoRules.argbToI420(pixels, width, height, matrix, y, u, v)
    // getInputImage の後は、同じ番号の ByteBuffer を使えないので、大きさは先に読む
    val capacity = checkNotNull(media.getInputBuffer(index)) { "no_input_buffer" }.capacity()
    val image = checkNotNull(media.getInputImage(index)) { "no_input_image" }
    write(y, width, height, image.planes[0])
    write(u, width / 2, height / 2, image.planes[1])
    write(v, width / 2, height / 2, image.planes[2])
    if (key) media.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
    media.queueInputBuffer(index, 0, capacity, ptsUs, 0)
    used = true
  }

  /** 符号化器ごとに違う並び（行の余白・1 つおきの色差）に合わせて写す */
  private fun write(from: ByteArray, w: Int, h: Int, plane: Image.Plane) {
    val to = plane.buffer
    val row = plane.rowStride
    val step = plane.pixelStride
    for (line in 0 until h) {
      if (step == 1) {
        (to as java.nio.Buffer).position(line * row)
        to.put(from, line * w, w)
      } else {
        for (col in 0 until w) to.put(line * row + col * step, from[line * w + col])
      }
    }
  }

  fun close() {
    if (closed) return
    closed = true
    inputs.clear()
    runCatching { media.stop() }
    runCatching { media.release() }
  }
}
