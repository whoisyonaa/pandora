package com.pandora.passwords;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

/**
 * One writer per process (including the Autofill reader). Uses the exact Directory.Data
 * paths from 1.0. A missing path is distinct from an unreadable or oversized file.
 * The target is replaced only after fsync and a full byte-equivalent UTF-8 readback.
 */
final class VaultFiles {
  static final int MAX_BYTES = 64 * 1024 * 1024;
  static final int KEEP = 5;
  static final long INTERVAL_MS = 15 * 60_000L;
  static final Object LOCK = new Object();

  interface Disk {
    /** False exclusively for ENOENT; any other error must throw. */
    boolean exists(File file) throws IOException;
    /** Must replace in the same directory, with no unlink-before-rename. */
    void replace(File source, File destination) throws IOException;
  }

  private final File current;
  private final File backups;
  private final Disk disk;

  VaultFiles(File root, Disk disk) {
    current = new File(root, "vault.pdv");
    backups = new File(root, "backups");
    this.disk = disk;
  }

  static boolean validBackup(String name) {
    return name != null && name.matches("vault\\.pdv\\.[1-5]|vault-[0-9]{10,16}-[0-9a-f]{32}\\.pdv");
  }

  private static void checkFile(File f) throws IOException {
    if (!f.isFile() || f.length() > MAX_BYTES) throw new IOException("Unreadable vault");
  }

  private static String readFile(File file) throws IOException {
    checkFile(file);
    try (Reader reader = new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8)) {
      StringBuilder s = new StringBuilder((int) file.length());
      char[] buffer = new char[16 * 1024];
      int n;
      while ((n = reader.read(buffer)) != -1) {
        if (s.length() + n > MAX_BYTES) throw new IOException("Vault too large");
        s.append(buffer, 0, n);
      }
      return s.toString();
    }
  }

  String read() throws IOException {
    synchronized (LOCK) { return disk.exists(current) ? readFile(current) : null; }
  }

  String readBackup(String name) throws IOException {
    if (!validBackup(name)) throw new IOException("Invalid backup name");
    synchronized (LOCK) { return readFile(new File(backups, name)); }
  }

  List<File> history() throws IOException {
    synchronized (LOCK) {
      if (!disk.exists(backups)) return Collections.emptyList();
      File[] list = backups.listFiles(f -> validBackup(f.getName()));
      if (list == null) throw new IOException("Cannot list backups");
      List<File> sorted = new ArrayList<>(Arrays.asList(list));
      Collections.sort(sorted, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
      return sorted;
    }
  }

  private static void verify(File file, String expected) throws IOException {
    checkFile(file);
    try (Reader reader = new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8)) {
      char[] buffer = new char[16 * 1024];
      int n, total = 0;
      while ((n = reader.read(buffer)) != -1) {
        if (total + n > expected.length() || !expected.regionMatches(total, new String(buffer, 0, n), 0, n))
          throw new IOException("Vault verification failed");
        total += n;
      }
      if (total != expected.length()) throw new IOException("Incomplete vault");
    }
  }

  /** Compare the actual file, not the last string read by WebView. This guard
   * runs inside the writer lock and again after the backup and temp writes. */
  private void confirmCurrent(String expected) throws IOException {
    if (expected == null) throw new IOException("Missing vault revision");
    String actual = "missing";
    if (disk.exists(current)) {
      checkFile(current);
      MessageDigest hash;
      try { hash = MessageDigest.getInstance("SHA-256"); }
      catch (NoSuchAlgorithmException unavailable) { throw new IOException("Unable to verify vault", unavailable); }
      try (FileInputStream in = new FileInputStream(current)) {
        byte[] buffer = new byte[16 * 1024];
        int n, total = 0;
        while ((n = in.read(buffer)) != -1) {
          total += n;
          if (total > MAX_BYTES) throw new IOException("Vault too large");
          hash.update(buffer, 0, n);
        }
      }
      String hex = "0123456789abcdef";
      StringBuilder digest = new StringBuilder(64);
      for (byte b : hash.digest()) digest.append(hex.charAt((b & 0xff) >>> 4)).append(hex.charAt(b & 15));
      actual = digest.toString();
    }
    if (!actual.equals(expected)) throw new IOException("Vault changed before replacement");
  }

  private void replace(File file, String contents, String expected) throws IOException {
    if (contents == null || contents.length() > MAX_BYTES) throw new IOException("Invalid vault");
    File temp = File.createTempFile(".pandora-", ".tmp", file.getParentFile());
    try {
      try (FileOutputStream out = new FileOutputStream(temp);
           OutputStreamWriter writer = new OutputStreamWriter(out, StandardCharsets.UTF_8)) {
        writer.write(contents);
        writer.flush();
        out.getFD().sync();
      }
      verify(temp, contents);
      if (current.equals(file)) confirmCurrent(expected);
      disk.replace(temp, file);
      // Do not retire older versions until the installed path reads back.
      verify(file, contents);
    } finally {
      // Only our private temp name, never the live file.
      if (temp.exists()) temp.delete();
    }
  }

  void write(String text, boolean preserve, String expected) throws IOException {
    synchronized (LOCK) {
      if (text == null || text.length() == 0 || text.length() > MAX_BYTES) throw new IOException("Invalid vault");
      confirmCurrent(expected);
      List<File> old = history();
      long now = System.currentTimeMillis();
      long age = old.isEmpty() ? Long.MAX_VALUE : now - old.get(0).lastModified();
      boolean copy = disk.exists(current) && (preserve || age < 0 || age >= INTERVAL_MS);
      if (copy) {
        if (!backups.isDirectory() && !backups.mkdirs()) throw new IOException("Cannot create backups");
        String name = "vault-" + now + "-" + UUID.randomUUID().toString().replace("-", "") + ".pdv";
        replace(new File(backups, name), readFile(current), null);
      }
      replace(current, text, expected);
      if (copy) {
        // Keep the newest copy even if the device clock changed.
        for (int i = KEEP - 1; i < old.size(); i++) old.get(i).delete();
      }
    }
  }
}
