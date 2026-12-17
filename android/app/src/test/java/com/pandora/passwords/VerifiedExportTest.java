package com.pandora.passwords;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.junit.Test;
import static org.junit.Assert.*;

public final class VerifiedExportTest {
  private static final class MemoryFile implements VerifiedExport.Document {
    final ByteArrayOutputStream sink = new ByteArrayOutputStream();
    int truncate;
    boolean change;
    @Override public OutputStream create() { return sink; }
    @Override public InputStream reopen() {
      byte[] bytes = sink.toByteArray();
      if (change) bytes[0] = (byte) (bytes[0] ^ 1);
      return new ByteArrayInputStream(Arrays.copyOf(bytes, bytes.length - truncate));
    }
  }

  @Test public void exactUtf8IncludingMultipleBlocks() throws Exception {
    MemoryFile file = new MemoryFile();
    StringBuilder text = new StringBuilder();
    for (int i = 0; i < 2048; i++) text.append("Синтетика,  поле  ,例\r\n");
    VerifiedExport.write(file, text.toString());
    assertArrayEquals(text.toString().getBytes(StandardCharsets.UTF_8), file.sink.toByteArray());
  }

  @Test public void missingOrDifferentBytesNeverReportSuccess() {
    MemoryFile shortFile = new MemoryFile();
    shortFile.truncate = 1;
    assertThrows(IOException.class, () -> VerifiedExport.write(shortFile, "one"));
    MemoryFile changed = new MemoryFile();
    changed.change = true;
    assertThrows(IOException.class, () -> VerifiedExport.write(changed, "two"));
    assertThrows(IOException.class, () -> VerifiedExport.write(new MemoryFile(), ""));
  }
}
