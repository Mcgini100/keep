package expo.modules.keepengine

import android.content.Context
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Makes videos play in the phone's own Gallery, not just inside Keep.
 *
 * Keep's player falls back to a software decoder when the hardware one
 * refuses a file; most Gallery apps don't, and show "unsupported file type".
 * The usual culprits are X/Instagram "GIFs": short, silent H.264 clips, often
 * with odd pixel sizes (say 498×281) that hardware decoders reject.
 *
 * For those, and for anything this phone has no decoder for, the file is
 * re-encoded once with the phone's own encoder (via Media3 Transformer), at
 * even dimensions. What a phone can encode, it can play. Everything else is
 * left untouched, so ordinary downloads are never re-encoded.
 */
@OptIn(markerClass = [UnstableApi::class])
object GalleryCompat {
  private const val TAG = "KeepGalleryCompat"
  /** Silent clips up to this long are treated as GIFs and always normalised. */
  private const val GIF_MAX_US = 60_000_000L
  private const val TIMEOUT_MIN = 10L

  data class Probe(
    val width: Int,
    val height: Int,
    val rotation: Int,
    val hasAudio: Boolean,
    val durationUs: Long,
    val decodable: Boolean
  ) {
    val oddSize get() = width % 2 != 0 || height % 2 != 0
    val gifLike get() = !hasAudio && durationUs in 1..GIF_MAX_US
    val needsFix get() = !decodable || oddSize || gifLike
  }

  fun probe(file: File): Probe? {
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(file.absolutePath)
      var video: MediaFormat? = null
      var hasAudio = false
      for (i in 0 until extractor.trackCount) {
        val f = extractor.getTrackFormat(i)
        val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("video/") && video == null) video = f
        if (mime.startsWith("audio/")) hasAudio = true
      }
      val v = video ?: return null
      val decodable = try {
        MediaCodecList(MediaCodecList.REGULAR_CODECS).findDecoderForFormat(v) != null
      } catch (_: Exception) {
        true // Can't tell; don't re-encode on a guess.
      }
      return Probe(
        width = v.getInteger(MediaFormat.KEY_WIDTH),
        height = v.getInteger(MediaFormat.KEY_HEIGHT),
        rotation = if (v.containsKey(MediaFormat.KEY_ROTATION)) v.getInteger(MediaFormat.KEY_ROTATION) else 0,
        hasAudio = hasAudio,
        durationUs = if (v.containsKey(MediaFormat.KEY_DURATION)) v.getLong(MediaFormat.KEY_DURATION) else 0L,
        decodable = decodable
      )
    } catch (e: Exception) {
      Log.w(TAG, "Probe failed for ${file.name}", e)
      return null
    } finally {
      extractor.release()
    }
  }

  /**
   * Replaces [file] with a Gallery-friendly MP4 when it needs one. Returns the
   * file to use: the original when nothing was needed or re-encoding failed.
   */
  fun ensure(context: Context, file: File, isCancelled: () -> Boolean = { false }): File {
    val p = probe(file) ?: return file
    if (!p.needsFix) return file
    val out = File(file.parentFile, "${file.nameWithoutExtension}.keep-compat.mp4").apply { delete() }
    return try {
      transcode(context, file, out, p, isCancelled)
      val target = File(file.parentFile, "${file.nameWithoutExtension}.mp4")
      if (target != file) file.delete()
      check(out.renameTo(target)) { "Could not replace the original" }
      if (target != file) file.delete()
      target
    } catch (e: InterruptedException) {
      out.delete()
      throw e
    } catch (e: Exception) {
      Log.w(TAG, "Re-encode failed for ${file.name}; keeping the original", e)
      out.delete()
      if (isCancelled()) throw InterruptedException("Cancelled")
      file
    }
  }

  private fun transcode(context: Context, src: File, dst: File, p: Probe, isCancelled: () -> Boolean) {
    // Output size after rotation, rounded down to even numbers.
    val (w, h) = if (p.rotation == 90 || p.rotation == 270) p.height to p.width else p.width to p.height
    val evenW = (w - w % 2).coerceAtLeast(2)
    val evenH = (h - h % 2).coerceAtLeast(2)

    val main = Handler(Looper.getMainLooper())
    val done = CountDownLatch(1)
    var failure: Throwable? = null
    var transformer: Transformer? = null

    // Transformer must be created and driven on a thread with a Looper.
    main.post {
      try {
        val effects = Effects(
          emptyList(),
          // A Presentation forces a real re-encode (not a copy) and fixes the size.
          listOf(Presentation.createForWidthAndHeight(evenW, evenH, Presentation.LAYOUT_SCALE_TO_FIT))
        )
        val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(src))).setEffects(effects).build()
        // A silent audio track: some players expect one, and it marks the file as
        // already fixed, so it is never re-encoded twice.
        val composition = Composition.Builder(EditedMediaItemSequence.Builder(item).build())
          .experimentalSetForceAudioTrack(true)
          .build()
        transformer = Transformer.Builder(context.applicationContext)
          .setVideoMimeType(MimeTypes.VIDEO_H264)
          .addListener(object : Transformer.Listener {
            override fun onCompleted(composition: Composition, exportResult: ExportResult) {
              done.countDown()
            }

            override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
              failure = exportException
              done.countDown()
            }
          })
          .build()
          .also { it.start(composition, dst.absolutePath) }
      } catch (e: Throwable) {
        failure = e
        done.countDown()
      }
    }

    val deadline = System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(TIMEOUT_MIN)
    while (!done.await(250, TimeUnit.MILLISECONDS)) {
      if (isCancelled()) {
        main.post { transformer?.cancel() }
        throw InterruptedException("Cancelled")
      }
      if (System.currentTimeMillis() > deadline) {
        main.post { transformer?.cancel() }
        throw IllegalStateException("Re-encode took too long")
      }
    }
    failure?.let { throw it }
    check(dst.isFile && dst.length() > 0) { "Re-encode produced no file" }
  }
}
