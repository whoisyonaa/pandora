package com.pandora.passwords;

import static org.junit.Assert.*;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.WindowManager;
import androidx.test.core.app.ActivityScenario;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;

/**
 * Test APK only. A disposable emulator and a newly created synthetic preview
 * vault are required by the caller. Never changes a window flag. The only way
 * to allow these two pictures is the user-facing switch in Pandora settings.
 */
final class PreviewFrames {
  private PreviewFrames() {}

  static void assertWindow(ActivityScenario<MainActivity> app, boolean expected) {
    assertEquals(35, Build.VERSION.SDK_INT);
    assertEquals("ranchu", Build.HARDWARE);
    final Bundle args = InstrumentationRegistry.getArguments();
    assertEquals("true", args.getString("pandoraIsolated"));
    assertEquals("true", args.getString("pandoraVisual"));
    app.onActivity(activity -> {
      assertEquals("com.pandora.passwords.preview", activity.getPackageName());
      assertTrue("The synthetic preview must be in the foreground", activity.hasWindowFocus());
      int flags = activity.getWindow().getAttributes().flags;
      assertEquals(expected, (flags & WindowManager.LayoutParams.FLAG_SECURE) != 0);
    });
  }

  static byte[] read(ActivityScenario<MainActivity> app) throws Exception {
    assertWindow(app, false);
    Bitmap image = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
    assertNotNull("Emulator cannot provide the requested frame", image);
    try (ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
      assertWindow(app, false);
      assertTrue(image.getWidth() >= 300 && image.getHeight() >= 480);
      assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, bytes));
      assertTrue(bytes.size() > 4096 && bytes.size() <= 2 * 1024 * 1024);
      return bytes.toByteArray();
    } finally { image.recycle(); }
  }

  // Transfer through the private instrumentation stream. No files on shared
  // storage, no console output from the app, no general screen capture driver.
  static void send(String page, byte[] frame) {
    assertTrue(page.equals("vault") || page.equals("settings"));
    String value = Base64.encodeToString(frame, Base64.NO_WRAP);
    for (int i = 0; i < value.length(); i += 8192) {
      Bundle data = new Bundle();
      data.putString("pandoraFrame", page + ":" + i + ":" + value.substring(i, Math.min(i + 8192, value.length())));
      InstrumentationRegistry.getInstrumentation().sendStatus(2, data);
    }
  }
}
