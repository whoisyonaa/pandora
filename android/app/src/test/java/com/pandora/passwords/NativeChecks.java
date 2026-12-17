package com.pandora.passwords;

import java.io.*;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.*;

/** Also runnable outside Gradle (no Android SDK or external network needed). */
public final class NativeChecks {
  private static final String PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  private static void ok(boolean value) { if (!value) throw new AssertionError(); }
  private static void same(Object a, Object b) { if (!Objects.equals(a, b)) throw new AssertionError("Difference"); }

  private static class TestDisk implements VaultFiles.Disk {
    boolean denyMetadata;
    boolean failCommit;
    boolean badBackupReadback;
    boolean changeDuringBackup;
    @Override public boolean exists(File f) throws IOException {
      if (denyMetadata) throw new IOException("Access denied");
      return f.exists();
    }
    @Override public void replace(File source, File destination) throws IOException {
      if (failCommit && "vault.pdv".equals(destination.getName())) throw new IOException("Simulated disk failure");
      Files.move(source.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
      if (changeDuringBackup && "backups".equals(destination.getParentFile().getName())) {
        Files.write(new File(destination.getParentFile().getParentFile(), "vault.pdv").toPath(), "external replacement".getBytes(StandardCharsets.UTF_8));
      }
      if (badBackupReadback && "backups".equals(destination.getParentFile().getName()))
        Files.write(destination.toPath(), "failed verification".getBytes(StandardCharsets.UTF_8));
    }
  }

  private static String revision(String value) throws Exception {
    if (value == null) return "missing";
    byte[] raw = java.security.MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
    StringBuilder digest = new StringBuilder();
    for (byte b : raw) digest.append(String.format(Locale.ROOT, "%02x", b & 0xff));
    return digest.toString();
  }

  public static void storage() throws Exception {
    File root = Files.createTempDirectory("pandora-test-").toFile();
    try {
      TestDisk disk = new TestDisk();
      VaultFiles vault = new VaultFiles(root, disk);
      same(null, vault.read());
      same(0, vault.history().size());
      disk.denyMetadata = true;
      try { vault.read(); throw new AssertionError(); } catch (IOException expected) { /* not "missing" */ }
      disk.denyMetadata = false;
      String first = "Синтетическая копия 一 😸\n";
      vault.write(first, false, "missing");
      try { vault.write("stale", false, "missing"); throw new AssertionError(); } catch (IOException expected) { /* another writer created it */ }
      try { vault.write("stale", true, revision("previous")); throw new AssertionError(); } catch (IOException expected) { /* stale metadata */ }
      same(0, vault.history().size());
      same(first, vault.read());
      vault.write("b", false, revision(first));
      same(first, vault.readBackup(vault.history().get(0).getName()));
      vault.write("c", false, revision("b"));
      same(1, vault.history().size());
      disk.failCommit = true;
      try { vault.write("failed", true, revision("c")); throw new AssertionError(); } catch (IOException expected) { /* previous survives */ }
      same("c", vault.read());
      disk.failCommit = false;
      disk.badBackupReadback = true;
      try { vault.write("unsaved", true, revision("c")); throw new AssertionError(); } catch (IOException expected) { /* target mismatch */ }
      same("c", vault.read());
      disk.badBackupReadback = false;
      disk.changeDuringBackup = true;
      try { vault.write("unsaved", true, revision("c")); throw new AssertionError(); } catch (IOException expected) { /* replaced during backup */ }
      same("external replacement", vault.read());
      disk.changeDuringBackup = false;
      for (int i = 0; i < 7; i++) vault.write("test-" + i, true, revision(vault.read()));
      same("test-6", vault.read());
      same(5, vault.history().size());
      for (File previous : vault.history()) ok(previous.setLastModified(System.currentTimeMillis() + 86_400_000L));
      vault.write("clock-rollback", false, revision("test-6"));
      boolean protectedPrevious = false;
      for (File previous : vault.history()) {
        if ("test-6".equals(vault.readBackup(previous.getName()))) protectedPrevious = true;
      }
      ok(protectedPrevious);
      same(5, vault.history().size());
      ok(Arrays.stream(root.listFiles()).noneMatch(f -> f.getName().endsWith(".tmp")));
      File original = new File(new File(root, "backups"), "vault.pdv.1");
      Files.write(original.toPath(), first.getBytes(StandardCharsets.UTF_8));
      same(first, vault.readBackup("vault.pdv.1"));
      try { vault.readBackup("unrelated.txt"); throw new AssertionError(); } catch (IOException expected) { /* no unrelated paths */ }
    } finally {
      try (java.util.stream.Stream<java.nio.file.Path> files = Files.walk(root.toPath())) {
        for (Object path : files.sorted(Comparator.reverseOrder()).toArray()) Files.deleteIfExists((java.nio.file.Path) path);
      }
    }
  }

  private static DirectFavicon.Icon parse(String header, byte[] body, String trailer) throws Exception {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    bytes.write(header.getBytes(StandardCharsets.US_ASCII));
    bytes.write(body);
    bytes.write(trailer.getBytes(StandardCharsets.US_ASCII));
    return DirectFavicon.parse(new ByteArrayInputStream(bytes.toByteArray()), System.nanoTime() + 2_000_000_000L);
  }

  public static void icons() throws Exception {
    ok(DirectFavicon.eligible("microsoft.com"));
    ok(!DirectFavicon.eligible("office.local"));
    ok(!DirectFavicon.eligible("host.test"));
    ok(!DirectFavicon.eligible("user@example.com/ignored"));
    ok(!DirectFavicon.eligible("127.0.0.1"));
    ok(!DirectFavicon.isPublic(InetAddress.getLoopbackAddress()));
    ok(!DirectFavicon.isPublic(InetAddress.getByAddress(new byte[] {10,0,0,1})));
    String request = new String(DirectFavicon.request("microsoft.com"), StandardCharsets.US_ASCII);
    ok(request.startsWith("GET /favicon.ico HTTP/1.1\r\nHost: microsoft.com\r\n"));
    for (String name : Arrays.asList("Cookie", "Referer", "Authorization", "User-Agent")) ok(!request.contains(name));
    byte[] pixel = Base64.getDecoder().decode(PIXEL);
    String start = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n";
    same("image/png", parse(start + "Content-Length: " + pixel.length + "\r\n\r\n", pixel, "").mime);
    same("image/png", parse(start + "Transfer-Encoding: chunked\r\n\r\n" + Integer.toHexString(pixel.length)
      + "\r\n", pixel, "\r\n0\r\n\r\n").mime);
    same(null, parse("HTTP/1.1 302 Found\r\n\r\n", pixel, ""));
    same(null, parse("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n", pixel, ""));
    same(null, parse(start + "\r\n", new byte[16], ""));
    try { parse(start + "Content-Length: " + (pixel.length + 5) + "\r\n\r\n", pixel, "");
      throw new AssertionError(); } catch (IOException expected) { /* truncated */ }
  }

  public static void sync() throws Exception {
    same("example.test", SyncTransport.endpoint("https://example.test:9443/v1/vault").getHost());
    same("encrypted", SyncTransport.read(new ByteArrayInputStream("encrypted".getBytes(StandardCharsets.UTF_8)), 9));
    try { SyncTransport.read(new ByteArrayInputStream(new byte[0]), 10); throw new AssertionError(); }
    catch (IOException expected) { /* incomplete snapshot */ }
    try { SyncTransport.endpoint("http://example.test"); throw new AssertionError(); }
    catch (IOException expected) { /* no cleartext */ }
  }

  public static void autofill() {
    same(CredentialFields.Kind.USERNAME, CredentialFields.classify(new String[]{"username"}, false, false, false));
    same(CredentialFields.Kind.USERNAME, CredentialFields.classify(null, false, true, false));
    same(CredentialFields.Kind.PASSWORD, CredentialFields.classify(new String[]{"currentPassword"}, true, false, false));
    same(CredentialFields.Kind.REJECT, CredentialFields.classify(new String[]{"newPassword"}, true, false, false));
    same(CredentialFields.Kind.REJECT, CredentialFields.classify(new String[]{"smsOTPCode"}, false, false, false));
    same(CredentialFields.Kind.REJECT, CredentialFields.classify(null, true, false, true));
    same(CredentialFields.Kind.SKIP, CredentialFields.classify(null, false, false, false));
  }

  public static void main(String[] args) throws Exception {
    autofill();
    storage();
    icons();
    sync();
    System.out.println("PASS native Java: atomic vault + backup rotation, private icons, bounded sync, native field policy");
  }
}
