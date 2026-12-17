package com.pandora.passwords;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Private temporary directory and Share sheet are deliberately not part of the export path. */
final class VerifiedExport {
  private VerifiedExport() {}

  interface Document {
    OutputStream create() throws IOException;
    InputStream reopen() throws IOException;
  }

  static void write(Document file, String text) throws IOException {
    if (text == null || text.isEmpty() || text.length() > VaultFiles.MAX_BYTES) throw new IOException("Invalid size");
    byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
    byte[] chunk = new byte[16 * 1024];
    try {
      if (bytes.length > VaultFiles.MAX_BYTES) throw new IOException("Invalid size");
      try (OutputStream target = file.create()) {
        if (target == null) throw new IOException("Unavailable");
        target.write(bytes);
        target.flush();
      }
      try (InputStream back = file.reopen()) {
        if (back == null) throw new IOException("Unavailable");
        int at = 0, n;
        while ((n = back.read(chunk)) != -1) {
          if (n <= 0 || at + n > bytes.length) throw new IOException("Wrong size");
          for (int i = 0; i < n; i++) if (chunk[i] != bytes[at++]) throw new IOException("Wrong data");
        }
        if (at != bytes.length) throw new IOException("Incomplete");
      }
    } finally {
      Arrays.fill(bytes, (byte) 0);
      Arrays.fill(chunk, (byte) 0);
    }
  }
}
