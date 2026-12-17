package com.pandora.passwords;

import java.io.*;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.net.ssl.HttpsURLConnection;

/** Size-bounded HTTPS only; the bridge never consumes redirects or returns arbitrary headers as data. */
final class SyncTransport {
  static final List<String> REQUEST_HEADERS = Arrays.asList(
      "authorization", "content-type", "if-match", "if-none-match", "cache-control", "pragma", "accept");
  static final List<String> RESPONSE_HEADERS = Arrays.asList("etag", "x-pandora-revision", "x-pandora-protocol",
      "retry-after", "x-ratelimit-remaining", "x-ratelimit-reset");

  static final class Result {
    final Map<String, String> headers = new HashMap<>();
    int status;
    String body = "";
  }

  static URL endpoint(String value) throws Exception {
    if (value == null || value.length() > 2048 || value.indexOf('\\') >= 0) throw new IOException();
    URI uri = new URI(value);
    if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null
        || uri.getRawQuery() != null || uri.getRawFragment() != null || uri.getPort() == 0 || uri.getPort() > 65535)
      throw new IOException();
    return uri.toURL();
  }

  static Result execute(String method, String url, Map<String, String> headers, String body) throws Exception {
    if (!"GET".equals(method) && !"PUT".equals(method) && !"HEAD".equals(method) && !"DELETE".equals(method)) throw new IOException();
    if (("PUT".equals(method)) != (body != null) || (body != null && body.length() > VaultFiles.MAX_BYTES))
      throw new IOException();
    URL target = endpoint(url);
    if ("DELETE".equals(method) && !ProviderPolicy.isKoofrCanary(target, headers)) throw new IOException();
    boolean update = ProviderPolicy.RELEASE_API.equals(target.toString());
    if (update) {
      if (!"GET".equals(method)) throw new IOException();
      for (String key : headers.keySet()) if (!"accept".equalsIgnoreCase(key) && !"cache-control".equalsIgnoreCase(key))
        throw new IOException();
    }
    int limit = update ? 512 * 1024 : VaultFiles.MAX_BYTES;
    HttpsURLConnection connection = (HttpsURLConnection) target.openConnection();
    try {
      connection.setConnectTimeout(update ? 7000 : 20_000);
      connection.setReadTimeout(update ? 9000 : 60_000);
      connection.setInstanceFollowRedirects(false);
      connection.setUseCaches(false);
      connection.setRequestMethod(method);
      connection.setRequestProperty("Accept-Encoding", "identity");
      for (Map.Entry<String, String> h : headers.entrySet()) {
        String value = h.getValue();
        if (!REQUEST_HEADERS.contains(h.getKey().toLowerCase(Locale.ROOT)) || value == null || value.length() > 8192
            || value.indexOf('\n') >= 0 || value.indexOf('\r') >= 0) throw new IOException();
        connection.setRequestProperty(h.getKey(), value);
      }
      if (body != null) {
        byte[] data = body.getBytes(StandardCharsets.UTF_8);
        if (data.length > VaultFiles.MAX_BYTES) throw new IOException();
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(data.length);
        try (OutputStream out = connection.getOutputStream()) { out.write(data); }
      }
      Result result = new Result();
      result.status = connection.getResponseCode();
      for (String name : RESPONSE_HEADERS) {
        String value = connection.getHeaderField(name);
        if (value != null && value.length() <= 2048) result.headers.put(name, value);
      }
      // An error document (or the body of a PUT response) is never needed by the app.
      if ("GET".equals(method) && result.status == 200) {
        String size = connection.getHeaderField("Content-Length");
        long length = size == null ? -1 : Long.parseLong(size);
        if (length < -1 || length > limit) throw new IOException();
        String encoding = connection.getContentEncoding();
        if (encoding != null && !encoding.equalsIgnoreCase("identity")) throw new IOException();
        try (InputStream in = connection.getInputStream()) { result.body = read(in, (int) length, limit); }
      }
      return result;
    } finally {
      connection.disconnect();
    }
  }

  static String read(InputStream in, int expected) throws IOException {
    return read(in, expected, VaultFiles.MAX_BYTES);
  }

  private static String read(InputStream in, int expected, int limit) throws IOException {
    if (expected > limit) throw new IOException();
    ByteArrayOutputStream out = new ByteArrayOutputStream(Math.max(expected, 0));
    byte[] chunk = new byte[32 * 1024];
    int n;
    while ((n = in.read(chunk)) != -1) {
      if (n > limit - out.size()) throw new IOException();
      out.write(chunk, 0, n);
    }
    if (expected >= 0 && out.size() != expected) throw new IOException("Incomplete snapshot");
    return out.toString("UTF-8");
  }
}
