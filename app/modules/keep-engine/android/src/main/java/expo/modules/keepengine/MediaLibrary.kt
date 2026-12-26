package expo.modules.keepengine

import android.content.ClipData
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import java.io.File

/**
 * Finished files: inside Keep, or in the phone's shared Gallery and Music.
 *
 * Android 10+ lets an app add its own files to the shared collections, and
 * read and delete them later, without asking for access to anyone else's.
 */
object MediaLibrary {
  private fun library(context: Context) = File(context.filesDir, "Keep").canonicalFile

  private fun ownFile(context: Context, uri: Uri): File {
    require(uri.scheme == "file") { "Expected a local file" }
    val file = File(requireNotNull(uri.path)).canonicalFile
    require(file.parentFile == library(context) && file.isFile && file.length() > 0) { "The file is missing" }
    return file
  }

  /**
   * Copies a library file to the Movies/Keep or Music/Keep album. An identical
   * copy saved earlier is reused. The source goes only once the copy is
   * published and its size matches.
   */
  fun save(context: Context, uri: String, audio: Boolean, deleteSource: Boolean): Map<String, Any?> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw IllegalStateException("Requires Android 10 or later")
    val source = ownFile(context, Uri.parse(uri))
    // Files downloaded before the Gallery fix get it now, in place.
    val file = if (audio) source else GalleryCompat.ensure(context, source)
    val collection =
      if (audio) MediaStore.Audio.Media.EXTERNAL_CONTENT_URI else MediaStore.Video.Media.EXTERNAL_CONTENT_URI
    val folder = (if (audio) Environment.DIRECTORY_MUSIC else Environment.DIRECTORY_MOVIES) + "/Keep"
    val shared = existing(context, collection, folder, file) ?: copy(context, collection, folder, mimeOf(file, audio), file)
    val length = file.length()
    val moved = deleteSource && size(context, shared.toString()) == length && file.delete()
    // The library file may have been renamed (e.g. .webm to .mp4); tell the app.
    return mapOf(
      "uri" to if (moved) shared.toString() else "file://${file.absolutePath}",
      "galleryUri" to shared.toString(),
      "size" to length.toDouble()
    )
  }

  private fun mimeOf(file: File, audio: Boolean) = when (file.extension.lowercase()) {
    "webm" -> if (audio) "audio/webm" else "video/webm"
    "mkv" -> "video/x-matroska"
    "3gp" -> "video/3gpp"
    "mp3" -> "audio/mpeg"
    "opus", "ogg" -> "audio/ogg"
    else -> if (audio) "audio/mp4" else "video/mp4"
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun existing(context: Context, collection: Uri, folder: String, file: File): Uri? =
    context.contentResolver.query(
      collection,
      arrayOf(MediaStore.MediaColumns._ID),
      "${MediaStore.MediaColumns.DISPLAY_NAME} = ? AND ${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.SIZE} = ?",
      arrayOf(file.name, "$folder/", file.length().toString()),
      null
    )?.use { c -> if (c.moveToFirst()) ContentUris.withAppendedId(collection, c.getLong(0)) else null }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun copy(context: Context, collection: Uri, folder: String, mime: String, file: File): Uri {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
      put(MediaStore.MediaColumns.MIME_TYPE, mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val destination = resolver.insert(collection, values) ?: throw IllegalStateException("Could not create the shared copy")
    try {
      val output = resolver.openOutputStream(destination, "w") ?: throw IllegalStateException("Could not write the shared copy")
      file.inputStream().use { input -> output.use { input.copyTo(it) } }
      val complete = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
      check(resolver.update(destination, complete, null, null) > 0) { "Could not finish saving" }
      return destination
    } catch (e: Throwable) {
      runCatching { resolver.delete(destination, null, null) }
      throw e
    }
  }

  fun size(context: Context, uri: String): Long = try {
    val parsed = Uri.parse(uri)
    if (parsed.scheme == "file") ownFile(context, parsed).length()
    else context.contentResolver.openFileDescriptor(parsed, "r")?.use { it.statSize } ?: -1L
  } catch (_: Exception) {
    -1L
  }

  fun delete(context: Context, uri: String): Boolean {
    val parsed = Uri.parse(uri)
    if (parsed.scheme == "file") return runCatching { ownFile(context, parsed).delete() }.getOrDefault(true)
    if (size(context, uri) < 0) return true // Already gone.
    // Android refuses for files an earlier install of Keep created.
    return try {
      context.contentResolver.delete(parsed, null, null) > 0
    } catch (_: SecurityException) {
      false
    }
  }

  fun share(context: Context, uris: List<String>, mime: String, title: String) {
    require(uris.isNotEmpty()) { "Nothing to share" }
    val streams = ArrayList(uris.map { u ->
      val parsed = Uri.parse(u)
      if (parsed.scheme == "file") {
        FileProvider.getUriForFile(context, "${context.packageName}.keepengine.updates", ownFile(context, parsed))
      } else parsed
    })
    val intent = Intent(if (streams.size == 1) Intent.ACTION_SEND else Intent.ACTION_SEND_MULTIPLE).setType(mime)
    if (streams.size == 1) intent.putExtra(Intent.EXTRA_STREAM, streams[0])
    else intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams)
    intent.clipData = ClipData.newRawUri(null, streams[0]).apply { streams.drop(1).forEach { addItem(ClipData.Item(it)) } }
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(
      Intent.createChooser(intent, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    )
  }

  /** Writes a small text file to the phone's Downloads folder. */
  fun writeDownload(context: Context, name: String, text: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw IllegalStateException("Requires Android 10 or later")
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      put(MediaStore.MediaColumns.MIME_TYPE, "application/json")
      put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
    }
    val target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
      ?: throw IllegalStateException("Could not write to Downloads")
    try {
      (resolver.openOutputStream(target, "w") ?: throw IllegalStateException("Could not write to Downloads"))
        .bufferedWriter().use { it.write(text) }
    } catch (e: Throwable) {
      runCatching { resolver.delete(target, null, null) }
      throw e
    }
  }
}
