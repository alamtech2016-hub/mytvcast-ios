package expo.modules.tvnet.relay

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class Registration(val token: String, val path: String)
class Stats(val hits: Int, val segHits: Int, val lastSegAt: Long)

/**
 * Local relay: the TV fetches http://<phone>:<port>/r/<token>/... and we stream the real (https / redirecting /
 * header-protected / HLS) content through. Port of companion/src/services/relay.js, verified on the real LG TV there:
 * the TV's DLNA renderer rejects https:// URIs and cannot send Referer/Cookie.
 *
 *   file  /r/<token>/video.<ext>      one URL, Range passed through
 *   hls   /r/<token>/index.m3u8       playlist rewritten on the fly
 *         /r/<token>/s/<id>.<ext>     numbered alias of a URL that appeared in a playlist we rewrote (nothing else)
 *
 * This is the only LAN-facing listener of the app, so: unguessable tokens only, aliases only resolve to URLs seen in
 * that stream's own playlists (a token cannot make us send your cookies to an arbitrary host), only clients accepted
 * by [allowClient] (the selected TV + this phone), GET/HEAD only, tokens expire after 6 hours.
 */
class Relay(private val allowClient: (String) -> Boolean, private val logSink: (String) -> Unit = {}) {
  companion object {
    const val HLS_MIME = "application/vnd.apple.mpegurl"
    private const val TTL_MS = 6L * 3600 * 1000
    private const val MAX_ENTRIES = 20
    private const val MAX_ALIASES = 50_000
    private const val MAX_PLAYLIST_BYTES = 5 * 1024 * 1024
    private const val UA = "Mozilla/5.0 (Linux; Android 15) MyTVCast/0.3"
    // Headers a caller may ask us to forward upstream; anything else is dropped.
    private val ALLOWED_HEADERS = setOf("referer", "origin", "cookie", "user-agent", "authorization", "accept-language")
    private val CREDENTIALS = setOf("cookie", "authorization")
    // Disguised HLS segments (served as image/octet-stream) are common: send them with a media type.
    private val SEGMENT_MIME = mapOf(
      "ts" to "video/mp2t", "m4s" to "video/mp4", "mp4" to "video/mp4", "m4v" to "video/mp4", "aac" to "audio/aac",
      "mp3" to "audio/mpeg", "m4a" to "audio/mp4", "vtt" to "text/vtt", "webvtt" to "text/vtt", "key" to "application/octet-stream",
    )
    private val ROUTE = Regex("^/r/([0-9a-f]{32})/(?:s/(\\d+)\\.[a-z0-9]{1,6}|[^/]+)$")
    private val REASONS = mapOf(200 to "OK", 206 to "Partial Content", 301 to "Moved Permanently", 302 to "Found", 400 to "Bad Request",
      403 to "Forbidden", 404 to "Not Found", 405 to "Method Not Allowed", 416 to "Range Not Satisfiable", 502 to "Bad Gateway")
  }

  private class Entry(val kind: String, val url: String, val mime: String, val headers: Map<String, String>) {
    val created = System.currentTimeMillis()
    val expires = created + TTL_MS
    val hits = AtomicInteger()
    val segHits = AtomicInteger()
    @Volatile var lastSegAt = 0L
    val aliases = ConcurrentHashMap<Int, String>()
    val ids = ConcurrentHashMap<String, Int>()
    val next = AtomicInteger(1)
  }

  private class Req(val method: String, val path: String, val headers: Map<String, String>)

  /** An open upstream response. [close] aborts the download (the TV seeked or stopped). */
  private class Upstream(val conn: HttpURLConnection, val code: Int, val finalUrl: String) {
    fun header(name: String): String? = conn.getHeaderField(name)
    fun body(): InputStream? = if (code >= 400) conn.errorStream else conn.inputStream
    fun close() = try { conn.disconnect() } catch (e: Exception) { /* already closed */ }
  }

  private val entries = ConcurrentHashMap<String, Entry>()
  private val rng = SecureRandom()
  private var pool = Executors.newCachedThreadPool()
  @Volatile private var server: ServerSocket? = null
  private val recentLog = ArrayDeque<String>()

  val port: Int get() = server?.localPort ?: 0
  val isRunning: Boolean get() = server != null

  private fun log(msg: String) {
    synchronized(recentLog) { recentLog.addLast(msg); while (recentLog.size > 300) recentLog.removeFirst() }
    logSink(msg)
  }
  fun recentLines(): List<String> = synchronized(recentLog) { recentLog.toList() }

  /** Bind on all interfaces. Pass 0 for an ephemeral port (tests). Returns the bound port. */
  @Synchronized fun start(port: Int): Int {
    server?.let { return it.localPort }
    val s = ServerSocket()
    s.reuseAddress = true
    s.bind(InetSocketAddress(port))
    server = s
    pool = Executors.newCachedThreadPool()
    thread(isDaemon = true, name = "relay-accept") {
      while (!s.isClosed) {
        try { val c = s.accept(); pool.execute { handle(c) } } catch (e: IOException) { break } catch (e: java.util.concurrent.RejectedExecutionException) { break }
      }
    }
    log("relay listening on :${s.localPort}")
    return s.localPort
  }

  @Synchronized fun stop() {
    try { server?.close() } catch (e: IOException) { /* ignore */ }
    server = null
    pool.shutdownNow()
    entries.clear()
    log("relay stopped")
  }

  fun register(url: String, mime: String, headers: Map<String, String>, kind: String): Registration {
    check(server != null) { "The relay is not running" }
    val bytes = ByteArray(16).also { rng.nextBytes(it) }
    val token = bytes.joinToString("") { "%02x".format(it) }
    val clean = headers.mapKeys { it.key.lowercase() }.filterKeys { it in ALLOWED_HEADERS }
      .mapValues { it.value.replace(Regex("[\\r\\n\\u0000]+"), " ").trim().take(8192) }.filterValues { it.isNotEmpty() }
    entries[token] = Entry(kind, url, mime, clean)
    val now = System.currentTimeMillis()
    entries.entries.removeIf { it.value.expires < now }
    while (entries.size > MAX_ENTRIES) entries.entries.minByOrNull { it.value.created }?.let { entries.remove(it.key) } ?: break
    val host = try { URL(url).host } catch (e: Exception) { "?" }
    log("registered $kind $host (forwarding headers: ${clean.keys.joinToString(",").ifEmpty { "none" }})")
    val path = if (kind == "hls") "/r/$token/index.m3u8" else "/r/$token/video.${extensionOf(url).ifEmpty { "mp4" }}"
    return Registration(token, path)
  }

  fun stats(token: String): Stats = entries[token]?.let { Stats(it.hits.get(), it.segHits.get(), it.lastSegAt) } ?: Stats(0, 0, 0)

  // ---------------------------------------------------------------- HTTP plumbing

  private fun extensionOf(url: String): String = try {
    Regex("\\.([a-z0-9]{2,5})$", RegexOption.IGNORE_CASE).find(URL(url).path)?.groupValues?.get(1)?.lowercase() ?: ""
  } catch (e: Exception) { "" }

  private fun readRequest(input: InputStream): Req? {
    val buf = ByteArrayOutputStream()
    var last4 = 0
    while (buf.size() < 16 * 1024) {
      val b = input.read()
      if (b < 0) return null
      buf.write(b)
      last4 = (last4 shl 8) or b
      if (last4 == 0x0D0A0D0A) break
    }
    val lines = buf.toString("ISO-8859-1").split("\r\n")
    val parts = lines.firstOrNull()?.split(" ") ?: return null
    if (parts.size < 2) return null
    val headers = HashMap<String, String>()
    for (l in lines.drop(1)) {
      val i = l.indexOf(':')
      if (i > 0) headers[l.substring(0, i).trim().lowercase()] = l.substring(i + 1).trim()
    }
    return Req(parts[0].uppercase(), parts[1], headers)
  }

  private fun writeHead(out: OutputStream, code: Int, headers: Map<String, String>) {
    val sb = StringBuilder("HTTP/1.1 $code ${REASONS[code] ?: "Status"}\r\n")
    headers.forEach { (k, v) -> sb.append(k).append(": ").append(v).append("\r\n") }
    sb.append("Connection: close\r\n\r\n")
    out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
  }

  private fun respond(out: OutputStream, code: Int, text: String = "") {
    val body = text.toByteArray()
    writeHead(out, code, mapOf("Content-Type" to "text/plain", "Content-Length" to body.size.toString()))
    out.write(body)
    out.flush()
  }

  private fun handle(s: Socket) {
    try {
      s.use {
        s.soTimeout = 60_000
        val remote = (s.inetAddress?.hostAddress ?: "").substringBefore('%')
        val out = s.getOutputStream()
        val req = readRequest(BufferedInputStream(s.getInputStream(), 8192)) ?: return
        try {
          route(req, remote, out)
        } catch (e: IOException) {
          // the TV closed the connection (seek/stop): normal
        } catch (e: Exception) {
          log("upstream failed: ${e.javaClass.simpleName} ${e.message}")
          try { respond(out, 502, "Upstream error") } catch (e2: IOException) { /* gone */ }
        }
      }
    } catch (e: IOException) { /* socket already closed */ }
  }

  private fun route(req: Req, remote: String, out: OutputStream) {
    if (!allowClient(remote)) return respond(out, 403, "Forbidden")
    val m = ROUTE.matchEntire(req.path.substringBefore('?')) ?: return respond(out, 404, "Not found")
    val token = m.groupValues[1]
    val alias = m.groupValues[2].ifEmpty { null }?.toInt()
    val entry = entries[token]
    if (entry == null || entry.expires < System.currentTimeMillis()) return respond(out, 404, "Not found")
    if (req.method != "GET" && req.method != "HEAD") return respond(out, 405, "Method not allowed")
    if (alias != null && entry.kind != "hls") return respond(out, 404, "Not found")

    val hits = entry.hits.incrementAndGet()
    if (entry.kind != "hls" || alias == null || hits <= 6) {
      val what = alias?.let { " -> " + (entry.aliases[it] ?: "?").replace(Regex("^https?://[^/]+"), "").take(70) } ?: ""
      log("${req.method} ${token.take(6)}…${alias?.let { "/s/$it" } ?: ""}$what range=${req.headers["range"] ?: "-"}")
    }
    if (entry.kind == "hls") serveHls(req, out, entry, token, alias) else streamResource(req, out, entry, entry.url, entry.mime)
  }

  // ---------------------------------------------------------------- upstream

  private fun forRedirect(h: Map<String, String>, from: String, to: String): Map<String, String> {
    fun origin(u: String) = URL(u).let { "${it.host}:${if (it.port == -1) it.defaultPort else it.port}" }
    return if (origin(from) == origin(to)) h else h.filterKeys { it !in CREDENTIALS }
  }

  private fun openUpstream(url: String, method: String, range: String?, headers: Map<String, String>, hops: Int = 0): Upstream {
    val c = URL(url).openConnection() as HttpURLConnection
    c.instanceFollowRedirects = false
    c.connectTimeout = 15_000
    c.readTimeout = 30_000
    c.requestMethod = method
    c.setRequestProperty("User-Agent", UA)
    c.setRequestProperty("Accept", "*/*")
    c.setRequestProperty("Accept-Encoding", "identity") // keep Content-Length/Range semantics exact
    headers.forEach { (k, v) -> c.setRequestProperty(k, v) } // the browser's own headers win over our defaults
    if (range != null) c.setRequestProperty("Range", range)
    val code = c.responseCode
    if (code in listOf(301, 302, 303, 307, 308) && hops < 5) {
      val loc = c.getHeaderField("Location")
      if (loc != null) {
        c.disconnect()
        val next = URL(URL(url), loc).toString()
        return openUpstream(next, method, range, forRedirect(headers, url, next), hops + 1)
      }
    }
    return Upstream(c, code, url)
  }

  private fun dlnaFeatures(seekable: Boolean) = "DLNA.ORG_OP=${if (seekable) "01" else "00"};DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000"

  /** Stream one upstream resource to the TV, honouring Range. */
  private fun streamResource(req: Req, out: OutputStream, entry: Entry, url: String, fallbackMime: String) {
    val range = req.headers["range"]
    var up = openUpstream(url, req.method, range, entry.headers)
    if (req.method == "HEAD" && up.code >= 400) { // many servers mishandle HEAD: ask with GET and drop the body
      up.close()
      up = openUpstream(url, "GET", range, entry.headers)
    }
    try {
      val upType = up.header("Content-Type") ?: ""
      val h = LinkedHashMap<String, String>()
      h["Content-Type"] = if (upType.startsWith("video/", true) || upType.startsWith("audio/", true)) upType else fallbackMime
      up.header("Content-Length")?.let { h["Content-Length"] = it }
      up.header("Content-Range")?.let { h["Content-Range"] = it }
      val ranges = up.header("Accept-Ranges") ?: if (up.code == 206) "bytes" else null
      ranges?.let { h["Accept-Ranges"] = it }
      h["transferMode.dlna.org"] = "Streaming"
      h["contentFeatures.dlna.org"] = dlnaFeatures(ranges != null)
      writeHead(out, up.code, h)
      if (req.method == "HEAD") { out.flush(); return }
      up.body()?.use { it.copyTo(out, 64 * 1024) }
      out.flush()
    } finally {
      up.close()
    }
  }

  private fun readLimited(input: InputStream, max: Int): String {
    val buf = ByteArrayOutputStream()
    val chunk = ByteArray(16 * 1024)
    while (true) {
      val n = input.read(chunk)
      if (n < 0) break
      buf.write(chunk, 0, n)
      if (buf.size() > max) throw IOException("playlist too large")
    }
    return buf.toString("UTF-8")
  }

  private fun aliasFor(entry: Entry, token: String, abs: String, origin: String): String {
    val id = entry.ids.computeIfAbsent(abs) {
      if (entry.aliases.size >= MAX_ALIASES) throw IllegalStateException("too many HLS resources")
      val n = entry.next.getAndIncrement()
      entry.aliases[n] = abs
      n
    }
    val ext = extensionOf(abs).ifEmpty { "bin" }.take(6)
    return "$origin/r/$token/s/$id.$ext"
  }

  private fun servePlaylist(req: Req, out: OutputStream, entry: Entry, token: String, url: String) {
    val up = openUpstream(url, "GET", null, entry.headers)
    try {
      if (up.code >= 400) return respond(out, up.code, "")
      val text = readLimited(up.body()!!, MAX_PLAYLIST_BYTES)
      val origin = "http://${req.headers["host"]}"
      val body = Hls.rewrite(text, up.finalUrl) { abs -> aliasFor(entry, token, abs, origin) }.toByteArray(Charsets.UTF_8)
      writeHead(out, 200, linkedMapOf(
        "Content-Type" to HLS_MIME, "Content-Length" to body.size.toString(), "Cache-Control" to "no-cache",
        "transferMode.dlna.org" to "Streaming", "contentFeatures.dlna.org" to dlnaFeatures(false),
      ))
      if (req.method != "HEAD") out.write(body)
      out.flush()
    } finally {
      up.close()
    }
  }

  private fun serveHls(req: Req, out: OutputStream, entry: Entry, token: String, alias: Int?) {
    if (alias == null) return servePlaylist(req, out, entry, token, entry.url)
    val url = entry.aliases[alias] ?: return respond(out, 404, "Not found")
    if (Hls.isPlaylistUrl(url)) return servePlaylist(req, out, entry, token, url) // variant/audio/subtitle playlists, rewritten again
    entry.segHits.incrementAndGet() // media downloads prove the TV is really playing
    entry.lastSegAt = System.currentTimeMillis()
    streamResource(req, out, entry, url, SEGMENT_MIME[extensionOf(url)] ?: "video/mp2t")
  }
}
