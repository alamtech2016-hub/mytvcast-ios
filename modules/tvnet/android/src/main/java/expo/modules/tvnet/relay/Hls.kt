package expo.modules.tvnet.relay

import java.net.URL

/** HLS playlist helpers (port of companion/src/services/hls.js rewritePlaylist). Pure Kotlin, no Android classes. */
object Hls {
  private val URI_ATTR = Regex("URI=\"([^\"]*)\"")

  fun isPlaylistUrl(url: String): Boolean = try {
    URL(url).path.lowercase().let { it.endsWith(".m3u8") || it.endsWith(".m3u") }
  } catch (e: Exception) { false }

  fun resolve(base: String, ref: String): String = URL(URL(base), ref).toString()

  /**
   * Rewrite every URI in a playlist through [map]: segment/variant lines and URI="..." attributes (keys, init maps,
   * alternate audio/subtitle playlists, I-frame playlists). `data:` URIs are left alone.
   */
  fun rewrite(text: String, baseUrl: String, map: (String) -> String): String =
    text.removePrefix("﻿").split(Regex("\r?\n")).joinToString("\n") { line ->
      val t = line.trim()
      when {
        t.isEmpty() -> line
        t.startsWith("#") -> URI_ATTR.replace(line) { m ->
          val u = m.groupValues[1]
          if (u.isNotEmpty() && !u.startsWith("data:", ignoreCase = true)) "URI=\"" + map(resolve(baseUrl, u)) + "\"" else m.value
        }
        else -> map(resolve(baseUrl, t))
      }
    }
}
