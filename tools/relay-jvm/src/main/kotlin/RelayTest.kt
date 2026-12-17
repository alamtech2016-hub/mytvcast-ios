import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import expo.modules.tvnet.relay.Relay
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.URL
import java.security.SecureRandom
import kotlin.system.exitProcess

// End-to-end test of the REAL Relay.kt / Hls.kt over real HTTP sockets (origin servers are in-process).

var failures = 0
fun check(name: String, ok: Boolean, detail: String = "") {
  println((if (ok) "PASS " else "FAIL ") + name + if (!ok && detail.isNotEmpty()) "  -> $detail" else "")
  if (!ok) failures++
}

class Resp(val code: Int, val headers: Map<String, String>, val body: ByteArray) { val text get() = String(body) }

fun http(url: String, method: String = "GET", headers: Map<String, String> = emptyMap()): Resp {
  val c = URL(url).openConnection() as HttpURLConnection
  c.requestMethod = method
  c.instanceFollowRedirects = false
  headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
  val code = c.responseCode
  val body = (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes() } ?: ByteArray(0)
  val h = c.headerFields.filterKeys { it != null }.mapKeys { it.key.lowercase() }.mapValues { it.value.last() }
  return Resp(code, h, body)
}

val data = ByteArray(300_000).also { SecureRandom().nextBytes(it) }
val seg1 = ByteArray(50_000).also { SecureRandom().nextBytes(it) }
val seg2 = ByteArray(40_000).also { SecureRandom().nextBytes(it) }
val key = ByteArray(16).also { SecureRandom().nextBytes(it) }
val init = ByteArray(800).also { SecureRandom().nextBytes(it) }
const val REFERER = "https://site.example/watch/7"

fun HttpExchange.send(code: Int, type: String, body: ByteArray, extra: Map<String, String> = emptyMap()) {
  responseHeaders.add("Content-Type", type)
  extra.forEach { (k, v) -> responseHeaders.add(k, v) }
  if (requestMethod == "HEAD") { responseHeaders.add("Content-Length", body.size.toString()); sendResponseHeaders(code, -1); close(); return }
  sendResponseHeaders(code, body.size.toLong())
  responseBody.use { it.write(body) }
}

fun HttpExchange.sendRanged(b: ByteArray, type: String) {
  val m = Regex("bytes=(\\d+)-(\\d*)").find(requestHeaders.getFirst("Range") ?: "")
  if (m != null) {
    val s = m.groupValues[1].toInt()
    val e = m.groupValues[2].ifEmpty { (b.size - 1).toString() }.toInt()
    send(206, type, b.copyOfRange(s, e + 1), mapOf("Content-Range" to "bytes $s-$e/${b.size}", "Accept-Ranges" to "bytes"))
  } else send(200, type, b, mapOf("Accept-Ranges" to "bytes"))
}

fun main() {
  // ---- origin B: a different host:port, to prove credentials are not leaked across a redirect
  val originB = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
    createContext("/echo") { ex ->
      val seen = "cookie=${ex.requestHeaders.getFirst("Cookie") ?: "none"};referer=${ex.requestHeaders.getFirst("Referer") ?: "none"}"
      ex.send(200, "video/mp4", seen.toByteArray())
    }
    start()
  }
  val bPort = originB.address.port

  // ---- origin A: hotlink-protected media + HLS
  lateinit var base: String
  val originA = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
    createContext("/") { ex ->
      val path = ex.requestURI.path
      val ref = ex.requestHeaders.getFirst("Referer")
      val ok = ref == REFERER && ex.requestHeaders.getFirst("Cookie") == "sid=secret"
      val openPaths = setOf("/plain.mp4", "/open.m3u8")
      if (path !in openPaths && !ok && path != "/redirect-b") return@createContext ex.send(200, "video/mp4", ByteArray(4000) { 1 })
      when (path) {
        "/plain.mp4", "/protected.mp4" -> ex.sendRanged(data, "application/octet-stream")
        "/redirect-b" -> { ex.responseHeaders.add("Location", "http://127.0.0.1:$bPort/echo"); ex.sendResponseHeaders(302, -1); ex.close() }
        "/master.m3u8" -> ex.send(200, "text/plain", (
          "#EXTM3U\n#EXT-X-VERSION:6\n" +
          "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"en\",URI=\"audio/en.m3u8\"\n" +
          "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nv/360.m3u8\n" +
          "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720\n$base/v/720.m3u8?tok=abc\n" +
          "#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI=\"v/iframe.m3u8\"\n").toByteArray())
        "/v/720.m3u8", "/v/360.m3u8" -> ex.send(200, "text/plain", (
          "#EXTM3U\n#EXT-X-TARGETDURATION:6\n" +
          "#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x00000000000000000000000000000001\n#EXT-X-MAP:URI=\"init.mp4\"\n" +
          "#EXTINF:6.0,\nseg1.jpg\n#EXTINF:6.0,\n$base/v/seg2.jpg\n#EXT-X-ENDLIST\n").toByteArray())
        "/audio/en.m3u8", "/v/iframe.m3u8" -> ex.send(200, "text/plain", "#EXTM3U\n#EXTINF:6.0,\nseg1.jpg\n#EXT-X-ENDLIST\n".toByteArray())
        "/v/seg1.jpg", "/audio/seg1.jpg" -> ex.sendRanged(seg1, "image/jpeg")
        "/v/seg2.jpg" -> ex.sendRanged(seg2, "image/jpeg")
        "/v/key.bin" -> ex.sendRanged(key, "application/octet-stream")
        "/v/init.mp4" -> ex.sendRanged(init, "application/octet-stream")
        "/open.m3u8" -> ex.send(200, "application/vnd.apple.mpegurl", "#EXTM3U\n#EXTINF:6.0,\n/v/seg1.jpg\n".toByteArray())
        else -> ex.send(404, "text/plain", ByteArray(0))
      }
    }
    start()
  }
  base = "http://127.0.0.1:${originA.address.port}"

  val relay = Relay({ true })
  val rp = relay.start(0)
  val rbase = "http://127.0.0.1:$rp"
  val good = mapOf("referer" to REFERER, "cookie" to "sid=secret", "user-agent" to "TestBrowser", "x-evil" to "dropped")

  // ---------------------------------------------------------------- file relay
  val f = relay.register("$base/protected.mp4", "video/mp4", good, "file")
  check("file path looks like /r/<32 hex>/video.mp4", Regex("^/r/[0-9a-f]{32}/video\\.mp4$").matches(f.path), f.path)
  val full = http(rbase + f.path)
  check("protected video is served in FULL (headers forwarded), not the 4KB placeholder", full.code == 200 && full.body.contentEquals(data), "code=${full.code} len=${full.body.size}")
  check("octet-stream origin gets a video MIME for the TV", full.headers["content-type"] == "video/mp4", full.headers["content-type"] ?: "")
  check("DLNA streaming header present", full.headers["transfermode.dlna.org"] == "Streaming")
  val part = http(rbase + f.path, headers = mapOf("Range" to "bytes=1000-1999"))
  check("Range request -> 206 with the exact slice", part.code == 206 && part.body.contentEquals(data.copyOfRange(1000, 2000)) && part.headers["content-range"] == "bytes 1000-1999/${data.size}")
  val head = http(rbase + f.path, "HEAD")
  check("HEAD answers with Content-Length and no body", head.code == 200 && head.headers["content-length"] == data.size.toString() && head.body.isEmpty())

  val bare = relay.register("$base/protected.mp4", "video/mp4", emptyMap(), "file")
  check("without the headers the same URL yields only the placeholder (headers matter)", http(rbase + bare.path).body.size == 4000)

  val redir = relay.register("$base/redirect-b", "video/mp4", good, "file")
  val echoed = http(rbase + redir.path).text
  check("cross-host redirect keeps Referer but DROPS the cookie", echoed == "cookie=none;referer=$REFERER", echoed)

  // ---------------------------------------------------------------- access control
  check("unknown token -> 404", http("$rbase/r/${"0".repeat(32)}/video.mp4").code == 404)
  check("malformed path -> 404", http("$rbase/r/not-a-token/video.mp4").code == 404 && http("$rbase/").code == 404)
  check("DELETE -> 405", http(rbase + f.path, "DELETE").code == 405)
  check("alias on a file entry -> 404", http("$rbase/r/${f.token}/s/1.ts").code == 404)
  val locked = Relay({ false })
  val lp = locked.start(0)
  val lr = locked.register("$base/plain.mp4", "video/mp4", emptyMap(), "file")
  check("clients not on the allow-list get 403", http("http://127.0.0.1:$lp${lr.path}").code == 403)
  locked.stop()

  // ---------------------------------------------------------------- HLS
  val h = relay.register("$base/master.m3u8", Relay.HLS_MIME, good, "hls")
  check("hls path is /r/<token>/index.m3u8", h.path.endsWith("/index.m3u8"))
  val master = http(rbase + h.path)
  val mtext = master.text
  check("master playlist: served as HLS, rewritten, no origin address leaks", master.code == 200 && master.headers["content-type"] == Relay.HLS_MIME &&
    mtext.startsWith("#EXTM3U") && !mtext.contains("${originA.address.port}"), mtext.take(200))
  val relayUrl = Regex("^http://127\\.0\\.0\\.1:$rp/r/[0-9a-f]{32}/s/\\d+\\.[a-z0-9]+$")
  val attrUris = Regex("URI=\"([^\"]+)\"").findAll(mtext).map { it.groupValues[1] }.toList()
  val lines = mtext.split("\n").filter { it.isNotBlank() && !it.startsWith("#") }
  check("every URI (variants, audio group, i-frame) points at the relay", attrUris.size == 2 && lines.size == 2 && (attrUris + lines).all { relayUrl.matches(it) }, (attrUris + lines).toString())

  val variant = http(lines[1]).text // the absolute-URL 720p variant (with a token query upstream)
  val keyUri = Regex("KEY:[^\n]*URI=\"([^\"]+)\"").find(variant)!!.groupValues[1]
  val mapUri = Regex("MAP:URI=\"([^\"]+)\"").find(variant)!!.groupValues[1]
  val segs = variant.split("\n").filter { it.isNotBlank() && !it.startsWith("#") }
  check("variant playlist: key, init map and relative + absolute segments are rewritten", segs.size == 2 && (listOf(keyUri, mapUri) + segs).all { relayUrl.matches(it) } && variant.contains("METHOD=AES-128") && variant.contains("IV=0x"))
  check("key and init map bytes are exact", http(keyUri).body.contentEquals(key) && http(mapUri).body.contentEquals(init))
  val s1 = http(segs[0])
  check("segment bytes exact and disguised image/jpeg is sent as video/mp2t", s1.body.contentEquals(seg1) && s1.headers["content-type"] == "video/mp2t", s1.headers["content-type"] ?: "")
  check("second (absolute-URL) segment exact", http(segs[1]).body.contentEquals(seg2))
  val sPart = http(segs[0], headers = mapOf("Range" to "bytes=10-19"))
  check("segment Range works", sPart.code == 206 && sPart.body.contentEquals(seg1.copyOfRange(10, 20)))
  check("audio playlist alias is rewritten again", http(attrUris[0]).text.startsWith("#EXTM3U"))
  val st = relay.stats(h.token)
  check("stats count the media segments the TV downloaded (playing proof)", st.segHits >= 4 && st.lastSegAt > 0 && st.hits > st.segHits, "segHits=${st.segHits} hits=${st.hits}")

  check("HLS aliases only resolve to URLs seen in that stream's playlists (9999 / 0 / foreign token)",
    http("$rbase/r/${h.token}/s/9999.ts").code == 404 && http("$rbase/r/${h.token}/s/0.ts").code == 404 && http("$rbase/r/${"a".repeat(32)}/s/1.ts").code == 404)

  val open = relay.register("$base/open.m3u8", Relay.HLS_MIME, emptyMap(), "hls")
  val ot = http(rbase + open.path).text
  check("absolute-path URI (/v/seg1.jpg) in a playlist resolves against the playlist URL", relayUrl.matches(ot.split("\n").first { it.isNotBlank() && !it.startsWith("#") }), ot)

  println("recent relay log lines: ${relay.recentLines().size}")
  relay.stop(); originA.stop(0); originB.stop(0)
  if (failures > 0) { println("\n$failures FAILED"); exitProcess(1) } else println("\nALL PASSED")
}
