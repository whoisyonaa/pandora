package com.pandora.passwords;

import static org.junit.Assert.*;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.List;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;

/**
 * Test process only. Trust just the freshly created public loopback certificate
 * for this instrumentation session. No CA installation and no hostname override.
 */
final class FixtureTls implements AutoCloseable {
  private final SSLSocketFactory initial;
  final String port;
  final String token;

  private FixtureTls(Bundle data) throws Exception {
    assertTrue(Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish"));
    assertEquals("com.pandora.passwords.preview", InstrumentationRegistry.getInstrumentation().getTargetContext().getPackageName());
    assertEquals("true", data.getString("pandoraIsolated"));
    port = data.getString("pandoraPort", "");
    token = data.getString("pandoraToken", "");
    assertTrue(port.matches("[0-9]{4,5}") && Integer.parseInt(port) > 1024 && Integer.parseInt(port) < 65536);
    assertTrue(token.matches("pdv1_[a-f0-9]{16}[.][A-Za-z0-9_-]{43}"));
    byte[] der = Base64.decode(data.getString("pandoraCert"), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    X509Certificate cert = (X509Certificate) CertificateFactory.getInstance("X.509")
        .generateCertificate(new ByteArrayInputStream(der));
    cert.checkValidity();
    cert.verify(cert.getPublicKey());
    assertTrue(cert.getNotAfter().getTime() - cert.getNotBefore().getTime() <= 86_400_000);
    assertEquals("CN=Pandora QA loopback", cert.getSubjectX500Principal().getName());
    assertEquals(2, cert.getSubjectAlternativeNames().size());
    for (List<?> alt : cert.getSubjectAlternativeNames()) {
      assertEquals(7, alt.get(0));
      assertTrue("127.0.0.1".equals(alt.get(1)) || "10.0.2.2".equals(alt.get(1)));
    }
    KeyStore anchors = KeyStore.getInstance(KeyStore.getDefaultType());
    anchors.load(null, null);
    anchors.setCertificateEntry("loopback", cert);
    TrustManagerFactory managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
    managers.init(anchors);
    SSLContext isolated = SSLContext.getInstance("TLS");
    isolated.init(null, managers.getTrustManagers(), null);
    initial = HttpsURLConnection.getDefaultSSLSocketFactory();
    HttpsURLConnection.setDefaultSSLSocketFactory(isolated.getSocketFactory());
  }

  static FixtureTls forRun() throws Exception {
    Bundle data = InstrumentationRegistry.getArguments();
    return data.containsKey("pandoraCert") ? new FixtureTls(data) : null;
  }

  // Production URL rules deliberately forbid private endpoints. Exercise the
  // real request encoder, response parser and ICO decoder on an independently
  // authenticated socket to the emulator's host alias. Never resolve or dial a
  // public site and never replace Pandora's DNS, hostname or TLS checks.
  String readIcon() throws Exception {
    if (Build.VERSION.SDK_INT < 24) throw new IllegalStateException("Endpoint verification requires API 24+");
    int iconPort = Integer.parseInt(InstrumentationRegistry.getArguments().getString("pandoraIconPort", "0"));
    assertTrue(iconPort > 1024 && iconPort < 65536);
    try (java.net.Socket transport = new java.net.Socket()) {
      transport.connect(new java.net.InetSocketAddress("10.0.2.2", iconPort), 7000);
      SSLSocketFactory factory = HttpsURLConnection.getDefaultSSLSocketFactory();
      try (javax.net.ssl.SSLSocket socket = (javax.net.ssl.SSLSocket) factory.createSocket(transport, "10.0.2.2", iconPort, true)) {
        socket.setSoTimeout(7000);
        javax.net.ssl.SSLParameters params = socket.getSSLParameters();
        params.setEndpointIdentificationAlgorithm("HTTPS");
        socket.setSSLParameters(params);
        socket.startHandshake();
        java.io.OutputStream out = socket.getOutputStream();
        out.write(DirectFavicon.request("microsoft.com"));
        out.flush();
        DirectFavicon.Icon icon = DirectFavicon.parse(new java.io.BufferedInputStream(socket.getInputStream()),
            System.nanoTime() + 8_000_000_000L);
        assertNotNull("ICO was not recognised", icon);
        assertEquals("image/x-icon", icon.mime);
        return Base64.encodeToString(icon.bytes, Base64.NO_WRAP);
      }
    }
  }

  void awaitServer() throws Exception {
    long end = android.os.SystemClock.elapsedRealtime() + 15_000;
    while (android.os.SystemClock.elapsedRealtime() < end) {
      HttpsURLConnection ping = (HttpsURLConnection) new java.net.URL("https://10.0.2.2:" + port + "/healthz").openConnection();
      try {
        ping.setUseCaches(false);
        ping.setConnectTimeout(1300);
        ping.setReadTimeout(1300);
        ping.setInstanceFollowRedirects(false);
        if (ping.getResponseCode() == 200) return;
      } catch (java.net.ConnectException notListening) {
        // The host runner is restarting its loopback process.
      } finally { ping.disconnect(); }
      android.os.SystemClock.sleep(200);
    }
    fail("Loopback server did not restart");
  }

  @Override public void close() {
    HttpsURLConnection.setDefaultSSLSocketFactory(initial);
  }
}
