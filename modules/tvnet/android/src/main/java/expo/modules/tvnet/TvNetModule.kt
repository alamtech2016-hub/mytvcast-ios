package expo.modules.tvnet

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.tvnet.relay.Relay
import java.net.DatagramPacket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.Callable
import java.util.concurrent.Executors

/**
 * LAN networking that plain JavaScript cannot do on a phone:
 *  - ssdpSearch : SSDP multicast discovery (UDP). Holds a WifiManager.MulticastLock, without which many
 *                 Android phones silently drop incoming multicast replies.
 *  - findOpenHosts / tcpProbe : fast parallel TCP connects, used by the fallback scan when multicast is
 *                 blocked (the LG renderer ignores unicast SSDP, so the UPnP port has to be found by probing).
 */
class TvNetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TvNet")

    AsyncFunction("ssdpSearch") { timeoutMs: Int, st: String -> ssdpSearch(timeoutMs, st) }

    // Open ports of one host within [from, to].
    AsyncFunction("tcpProbe") { host: String, from: Int, to: Int, timeoutMs: Int -> tcpProbe(host, from, to, timeoutMs) }

    // Hosts "<prefix>.1" .. "<prefix>.254" that accept a TCP connection on `port` (e.g. 3001 = LG webOS).
    AsyncFunction("findOpenHosts") { prefix: String, port: Int, timeoutMs: Int -> findOpenHosts(prefix, port, timeoutMs) }

    // This phone's Wi-Fi IPv4 address (null when not on Wi-Fi).
    AsyncFunction("wifiIp") { -> wifiInterface()?.let { ipv4Of(it)?.hostAddress } }

    // This phone's address on the same subnet as the TV: the address the TV must use to reach the relay.
    AsyncFunction("lanIpFor") { tvIp: String -> lanIpFor(tvIp) }

    // ---- relay (see relay/Relay.kt) ----
    AsyncFunction("relayStart") { port: Int -> relay.start(port) }
    AsyncFunction("relayStop") { -> relay.stop() }
    AsyncFunction("relaySetTv") { ip: String -> allowedClients.clear(); allowedClients.add(ip) }
    AsyncFunction("relayRegister") { url: String, mime: String, headers: Map<String, String>, kind: String ->
      val r = relay.register(url, mime, headers, kind)
      mapOf("token" to r.token, "path" to r.path)
    }
    AsyncFunction("relayStats") { token: String ->
      val s = relay.stats(token)
      mapOf("hits" to s.hits.toDouble(), "segHits" to s.segHits.toDouble(), "lastSegAt" to s.lastSegAt.toDouble())
    }
    AsyncFunction("relayLog") { -> relay.recentLines() }

    // Foreground service so playback keeps going with the screen off.
    AsyncFunction("startKeepAlive") { title: String ->
      RelayService.start((appContext.reactContext ?: throw IllegalStateException("Android context is not available")).applicationContext, title)
    }
    AsyncFunction("stopKeepAlive") { -> appContext.reactContext?.applicationContext?.let { RelayService.stop(it) } }
  }

  // Only the selected TV and this phone itself may use the relay.
  private val allowedClients = java.util.concurrent.CopyOnWriteArraySet<String>()
  private val relay = Relay(allowClient = { ip -> isAllowedClient(ip) }, logSink = { Log.i("MyTVCast", it) })

  private fun isAllowedClient(ip: String): Boolean {
    if (ip in allowedClients || ip == "127.0.0.1" || ip == "::1" || ip == "0:0:0:0:0:0:0:1") return true
    return NetworkInterface.getNetworkInterfaces()?.toList().orEmpty().any { n -> n.inetAddresses.toList().any { it.hostAddress?.substringBefore('%') == ip } }
  }

  private fun lanIpFor(tvIp: String): String? {
    fun toInt(a: Inet4Address) = a.address.fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xff) }
    val tv = try { InetAddress.getByName(tvIp) as? Inet4Address } catch (e: Exception) { null }
    if (tv != null) {
      for (n in NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()) {
        for (ia in n.interfaceAddresses) {
          val a = ia.address as? Inet4Address ?: continue
          if (a.isLoopbackAddress) continue
          val mask = if (ia.networkPrefixLength.toInt() == 0) 0L else (0xFFFFFFFFL shl (32 - ia.networkPrefixLength.toInt())) and 0xFFFFFFFFL
          if ((toInt(a) and mask) == (toInt(tv) and mask)) return a.hostAddress
        }
      }
    }
    return wifiInterface()?.let { ipv4Of(it)?.hostAddress } // fallback: the Wi-Fi address
  }

  private fun ipv4Of(n: NetworkInterface): Inet4Address? =
    n.inetAddresses.toList().filterIsInstance<Inet4Address>().firstOrNull { !it.isLoopbackAddress }

  // The Wi-Fi interface: prefer wlan0-style names, then Ethernet, never cellular (rmnet, ccmni) or tunnels.
  private fun wifiInterface(): NetworkInterface? {
    val all = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
    fun usable(n: NetworkInterface) = try { n.isUp && !n.isLoopback && n.supportsMulticast() && ipv4Of(n) != null } catch (e: Exception) { false }
    return all.firstOrNull { it.name.startsWith("wlan") && usable(it) }
      ?: all.firstOrNull { it.name.startsWith("eth") && usable(it) }
      ?: all.firstOrNull { usable(it) && listOf("rmnet", "ccmni", "tun", "dummy", "ppp", "clat").none { p -> it.name.startsWith(p) } }
  }

  private fun ssdpSearch(timeoutMs: Int, st: String): List<Map<String, String>> {
    val ctx = appContext.reactContext ?: throw IllegalStateException("Android context is not available")
    val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    val lock = wifi.createMulticastLock("mytvcast-ssdp")
    lock.setReferenceCounted(false)
    lock.acquire()

    val found = LinkedHashMap<String, Map<String, String>>() // keyed by LOCATION: one device answers once per interface
    val socket = MulticastSocket()
    try {
      wifiInterface()?.let { socket.setNetworkInterface(it) } // send out of Wi-Fi, not mobile data
      socket.setTimeToLive(2)
      val group = InetSocketAddress(InetAddress.getByName("239.255.255.250"), 1900)
      val msg = ("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\n" +
        "ST: $st\r\nUSER-AGENT: Android UPnP/1.1 MyTVCast/0.2\r\n\r\n").toByteArray()

      val deadline = System.currentTimeMillis() + timeoutMs
      var nextSend = 0L
      val buf = ByteArray(4096)
      while (true) {
        val now = System.currentTimeMillis()
        if (now >= deadline) break
        if (now >= nextSend) { // UDP is lossy: resend every 1.2 s
          socket.send(DatagramPacket(msg, msg.size, group))
          nextSend = now + 1200
        }
        socket.soTimeout = minOf(400L, deadline - now).toInt().coerceAtLeast(1)
        try {
          val p = DatagramPacket(buf, buf.size)
          socket.receive(p)
          val headers = HashMap<String, String>()
          String(p.data, 0, p.length, Charsets.UTF_8).split("\r\n").drop(1).forEach { line ->
            val i = line.indexOf(':')
            if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
          }
          val loc = headers["location"]
          if (loc != null && loc.startsWith("http")) {
            found.putIfAbsent(loc, mapOf(
              "ip" to (p.address?.hostAddress ?: ""), "location" to loc,
              "usn" to (headers["usn"] ?: ""), "st" to (headers["st"] ?: ""), "server" to (headers["server"] ?: ""),
            ))
          }
        } catch (e: SocketTimeoutException) {
          // keep waiting until the deadline
        }
      }
    } finally {
      socket.close()
      lock.release()
    }
    return found.values.toList()
  }

  private fun connects(host: String, port: Int, timeoutMs: Int): Boolean = try {
    Socket().use { it.connect(InetSocketAddress(host, port), timeoutMs); true }
  } catch (e: Exception) { false }

  private fun tcpProbe(host: String, from: Int, to: Int, timeoutMs: Int): List<Int> {
    val pool = Executors.newFixedThreadPool(minOf(256, maxOf(1, to - from + 1)))
    try {
      val futures = (from..to).map { port -> pool.submit(Callable { if (connects(host, port, timeoutMs)) port else -1 }) }
      return futures.map { it.get() }.filter { it > 0 }.sorted()
    } finally {
      pool.shutdownNow()
    }
  }

  private fun findOpenHosts(prefix: String, port: Int, timeoutMs: Int): List<String> {
    val pool = Executors.newFixedThreadPool(128)
    try {
      val futures = (1..254).map { i -> val host = "$prefix.$i"; pool.submit(Callable { if (connects(host, port, timeoutMs)) host else "" }) }
      return futures.map { it.get() }.filter { it.isNotEmpty() }
    } finally {
      pool.shutdownNow()
    }
  }
}
