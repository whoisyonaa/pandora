package com.pandora.passwords;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.net.ssl.*;

/**
 * A deliberately narrow icon client. Only DNS + direct TLS to the chosen site,
 * no WebView, third-party catalogue, CookieHandler, proxies, redirects or referrers.
 * All DNS results must be public. The checked address, not a second lookup, is used.
 */
final class DirectFavicon {
  static final int LIMIT = 128 * 1024;
  static final String ACCEPT = "image/png,image/x-icon,image/vnd.microsoft.icon";

  static boolean eligible(String host) {
    if (host == null || host.length() > 253 || !host.contains(".")
        || host.matches("[0-9.]+") || host.matches(".*\\.(localhost|local|internal|lan|home|corp|private|localdomain|test|invalid|example|onion|arpa|alt)"))
      return false;
    for (String label : host.split("\\.", -1)) {
      if (label.length() > 63 || !label.matches("[a-z0-9](?:[a-z0-9-]*[a-z0-9])?")) return false;
    }
    return true;
  }

  static boolean isPublic(InetAddress address) {
    if (address == null || address.isAnyLocalAddress() || address.isLoopbackAddress()
        || address.isLinkLocalAddress() || address.isSiteLocalAddress() || address.isMulticastAddress()) return false;
    byte[] ip = address.getAddress();
    int a = ip[0] & 255, b = ip[1] & 255, c = ip[2] & 255;
    if (ip.length == 4) {
      return a > 0 && a < 224 && !(a == 100 && b >= 64 && b <= 127)
        && !(a == 192 && ((b == 0 && (c == 0 || c == 2)) || (b == 88 && c == 99)))
        && !(a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
        && !(a == 203 && b == 0 && c == 113);
    }
    int d = ip[3] & 255;
    return ip.length == 16 && (a & 224) == 32
      && !(a == 32 && b == 1 && (c <= 1 || (c == 13 && d == 184)))
      && !(a == 32 && b == 2) && !(a == 63 && b == 255 && (c & 240) == 0);
  }

  static byte[] request(String host) throws IOException {
    if (!eligible(host)) throw new IOException("Invalid site");
    return ("GET /favicon.ico HTTP/1.1\r\nHost: " + host + "\r\nAccept: " + ACCEPT
      + "\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
  }

  static final class Icon {
    final byte[] bytes;
    final String mime;
    Icon(byte[] data, String mime) { this.bytes = data; this.mime = mime; }
  }

  static Icon fetch(String host) throws IOException {
    if (!eligible(host)) return null;
    long deadline = System.nanoTime() + 6_000_000_000L;
    InetAddress[] answers = InetAddress.getAllByName(host + ".");
    InetAddress approved = null;
    for (InetAddress answer : answers) {
      if (!isPublic(answer)) return null;
      if (approved == null || answer instanceof Inet4Address) approved = answer;
    }
    if (approved == null || System.nanoTime() >= deadline) return null;
    try (Socket tcp = new Socket()) {
      tcp.connect(new InetSocketAddress(approved, 443), 2600);
      tcp.setSoTimeout(2800);
      SSLSocketFactory tls = (SSLSocketFactory) SSLSocketFactory.getDefault();
      try (SSLSocket ssl = (SSLSocket) tls.createSocket(tcp, host, 443, true)) {
        List<String> versions = new ArrayList<>();
        for (String version : ssl.getEnabledProtocols())
          if ("TLSv1.2".equals(version) || "TLSv1.3".equals(version)) versions.add(version);
        if (versions.isEmpty()) return null;
        ssl.setEnabledProtocols(versions.toArray(new String[0]));
        ssl.setSoTimeout(2800);
        ssl.startHandshake();
        // Android's default trust manager validates the chain; check the expected hostname separately.
        if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.getSession())) return null;
        if (System.nanoTime() >= deadline) return null;
        OutputStream out = ssl.getOutputStream();
        out.write(request(host));
        out.flush();
        return parse(new BufferedInputStream(ssl.getInputStream()), deadline);
      }
    }
  }

  private static final class Reader {
    final InputStream in;
    final long deadline;
    int overhead = 16 * 1024;
    Reader(InputStream stream, long deadline) { in = stream; this.deadline = deadline; }
    void check() throws IOException {
      if (System.nanoTime() >= deadline) throw new SocketTimeoutException();
    }
    String line() throws IOException {
      StringBuilder line = new StringBuilder();
      while (--overhead > 0) {
        check();
        int value = in.read();
        if (value == '\r' && in.read() == '\n') return line.toString();
        if (value < 32 && value != '\t') throw new IOException("Invalid header");
        line.append((char) value);
      }
      throw new IOException("Header too long");
    }
    void transfer(ByteArrayOutputStream out, int length, boolean toEnd) throws IOException {
      if (length < 0 || length > LIMIT - out.size()) throw new IOException("Icon too large");
      byte[] bytes = new byte[Math.min(8192, Math.max(1, length))];
      while (length > 0) {
        check();
        int n = in.read(bytes, 0, Math.min(length, bytes.length));
        if (n < 0) { if (toEnd) return; throw new EOFException(); }
        out.write(bytes, 0, n);
        length -= n;
      }
      if (toEnd && in.read() != -1) throw new IOException("Icon too large");
    }
  }

  /** Only a single, uncompressed HTTP/1.x 200 response is accepted. */
  static Icon parse(InputStream stream, long deadline) throws IOException {
    Reader r = new Reader(stream, deadline);
    if (!r.line().matches("HTTP/1\\.[01] 200(?: .*)?")) return null;
    Map<String, String> headers = new HashMap<>();
    while (true) {
      String line = r.line();
      if (line.isEmpty()) break;
      int colon = line.indexOf(':');
      if (colon <= 0) return null;
      String key = line.substring(0, colon).toLowerCase(Locale.ROOT);
      if (!key.matches("[a-z0-9-]+")) return null;
      if (!Arrays.asList("content-type", "content-length", "transfer-encoding", "content-encoding").contains(key)) continue;
      if (headers.put(key, line.substring(colon + 1).trim().toLowerCase(Locale.ROOT)) != null) return null;
    }
    String type = headers.get("content-type");
    if (type == null || !Arrays.asList("image/png", "image/x-icon", "image/ico", "image/vnd.microsoft.icon",
        "application/octet-stream").contains(type.split(";", 2)[0].trim())) return null;
    if (headers.containsKey("content-encoding") && !"identity".equals(headers.get("content-encoding"))) return null;
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    String transfer = headers.get("transfer-encoding"), length = headers.get("content-length");
    if (transfer != null) {
      if (!"chunked".equals(transfer) || length != null) return null;
      while (true) {
        String size = r.line().split(";", 2)[0];
        if (!size.matches("[a-fA-F0-9]{1,6}")) return null;
        int count = Integer.parseInt(size, 16);
        if (count == 0) { if (!r.line().isEmpty()) return null; break; }
        r.transfer(out, count, false);
        if (!r.line().isEmpty()) return null;
      }
    } else if (length != null) {
      if (!length.matches("[0-9]{1,7}")) return null;
      r.transfer(out, Integer.parseInt(length), false);
    } else r.transfer(out, LIMIT, true);
    return identify(out.toByteArray());
  }

  static Icon identify(byte[] bytes) {
    if (bytes == null || bytes.length > LIMIT) return null;
    ByteBuffer b = ByteBuffer.wrap(bytes);
    if (png(b, 0, bytes.length)) return new Icon(bytes, "image/png");
    if (bytes.length < 22 || b.order(ByteOrder.LITTLE_ENDIAN).getInt(0) != 0x10000) return null;
    int count = b.getShort(4) & 65535;
    if (count < 1 || count > 64 || bytes.length < 6 + count * 16) return null;
    for (int i = 0; i < count; i++) {
      int p = 6 + 16 * i;
      int len = b.getInt(p + 8), pos = b.getInt(p + 12);
      if (pos < 6 + count * 16 || len < 32 || pos > bytes.length - len) return null;
      if (png(b.duplicate(), pos, len)) continue;
      if (len < 40 || !Arrays.asList(40, 108, 124).contains(b.getInt(pos))) return null;
      int w = b.getInt(pos + 4), h = Math.abs(b.getInt(pos + 8));
      if (w < 1 || w > 256 || h < 1 || h > 512) return null;
    }
    return new Icon(bytes, "image/x-icon");
  }

  private static boolean png(ByteBuffer b, int pos, int len) {
    if (len < 33 || b.order(ByteOrder.BIG_ENDIAN).getLong(pos) != 0x89504E470D0A1A0AL
        || b.getInt(pos + 12) != 0x49484452) return false;
    int w = b.getInt(pos + 16), h = b.getInt(pos + 20);
    return w >= 1 && w <= 1024 && h >= 1 && h <= 1024;
  }
}
