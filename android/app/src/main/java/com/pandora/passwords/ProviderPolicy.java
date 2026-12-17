package com.pandora.passwords;

import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.text.Normalizer;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Fixed destinations shared by the native release checker and the Koofr setup. */
final class ProviderPolicy {
  static final String RELEASE_API = "https://api.github.com/repos/whoisyonaa/pandora/releases/latest";
  static final Pattern PROBE_PATH = Pattern.compile("^/dav/Koofr/([^/]+)/pandora-sync-check-[0-9a-f]{32}\\.tmp$");

  private ProviderPolicy() {}

  static boolean isKoofrCanary(URL target, Map<String, String> headers) {
    if (!"https".equals(target.getProtocol()) || !"app.koofr.net".equals(target.getHost())
        || target.getPort() != -1 || target.getQuery() != null || target.getRef() != null || target.getUserInfo() != null)
      return false;
    Matcher match = PROBE_PATH.matcher(target.getPath());
    if (!match.matches() || match.group(1).contains("+")) return false;
    try {
      String folder = URLDecoder.decode(match.group(1), "UTF-8");
      if (!Normalizer.isNormalized(folder, Normalizer.Form.NFC) || !folder.equals(folder.trim())
          || !folder.matches("^[\\p{L}\\p{M}\\p{N}_-][\\p{L}\\p{M}\\p{N} _-]{0,59}$")) return false;
      boolean condition = false;
      boolean auth = false;
      Set<String> seen = new HashSet<>();
      for (Map.Entry<String, String> header : headers.entrySet()) {
        String key = header.getKey().toLowerCase(Locale.ROOT);
        if (!seen.add(key) || !("if-match".equals(key) || "authorization".equals(key) ||
            "cache-control".equals(key) || "pragma".equals(key))) return false;
        if ("if-match".equals(key))
          condition = header.getValue() != null && header.getValue().matches("^\"[\\x21\\x23-\\x7e]{1,496}\"$");
        if ("authorization".equals(key))
          auth = header.getValue() != null && header.getValue().matches("^Basic [A-Za-z0-9+/=]+$");
      }
      return condition && auth;
    } catch (Exception ignored) { return false; }
  }

  static boolean isProjectLink(String value) {
    if (value == null || value.length() > 180) return false;
    try {
      URI uri = new URI(value);
      if (!"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null || uri.getPort() != -1 ||
          uri.getRawQuery() != null || uri.getRawFragment() != null) return false;
      if ("app.koofr.net".equals(uri.getHost())) return "/".equals(uri.getRawPath());
      if (!"github.com".equals(uri.getHost())) return false;
      return uri.getRawPath().matches("^/whoisyonaa/pandora(?:/releases(?:/tag/[A-Za-z0-9][A-Za-z0-9._-]{0,79})?)?$");
    } catch (Exception ignored) { return false; }
  }
}
