package com.pandora.passwords;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.WindowInsets;
import android.view.WindowManager;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Separate opt-in measurement on the blank, protected AOSP 35 fixture only.
 * No files or pixels leave this process. The window stays FLAG_SECURE. */
@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 35)
public final class SystemFrameTest {
  private static void verify(MainActivity a) {
    assertEquals("com.pandora.passwords.preview", a.getPackageName());
    assertTrue(a.hasWindowFocus());
    assertTrue((a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0);
    assertFalse(new File(a.getFilesDir(), "vault.pdv").exists());
  }

  @Test public void emptyWindowNavigationContrast() {
    Bundle args = InstrumentationRegistry.getArguments();
    assumeTrue("true".equals(args.getString("pandoraIsolated")));
    assumeTrue("true".equals(args.getString("pandoraCheckBars")));
    assertEquals(35, Build.VERSION.SDK_INT);
    assertEquals("ranchu", Build.HARDWARE);
    android.app.Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    assertEquals("com.pandora.passwords.preview", instrumentation.getTargetContext().getPackageName());
    assertFalse(new File(instrumentation.getTargetContext().getFilesDir(), "vault.pdv").exists());
    try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      SystemClock.sleep(2700);
      AtomicInteger row = new AtomicInteger();
      AtomicInteger palette = new AtomicInteger();
      app.onActivity(a -> {
        verify(a);
        WindowInsets insets = a.getWindow().getDecorView().getRootWindowInsets();
        assertNotNull(insets);
        row.set(insets.getInsets(WindowInsets.Type.navigationBars()).bottom);
        // Sample the frame COLOR ONLY, on an empty 1x1 canvas. No views, views'
        // contents, app pixels or WebView canvas are read. FLAG_SECURE is never
        // relaxed. The system screenshot masks this background under the icons.
        android.view.View parent = (android.view.View)a.getBridge().getWebView().getParent();
        android.graphics.drawable.Drawable background = parent.getBackground();
        assertTrue(background instanceof android.graphics.drawable.ColorDrawable);
        assertEquals(1080, parent.getWidth());
        assertEquals(2400, parent.getHeight());
        Bitmap swatch = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
        try {
          android.graphics.Canvas canvas = new android.graphics.Canvas(swatch);
          canvas.translate(-540, -2400 + row.get() / 2);
          background.draw(canvas);
          palette.set(swatch.getPixel(0, 0));
          assertEquals(MainActivity.lightNavigation(a) ? 0xffececee : 0xff0c0c0d, palette.get());
        } finally { swatch.recycle(); }
      });
      assertTrue("Expected a three-button portrait fixture", row.get() >= 80 && row.get() <= 160);
      Bitmap frame = instrumentation.getUiAutomation().takeScreenshot();
      assertNotNull(frame);
      try {
        app.onActivity(SystemFrameTest::verify);
        assertEquals(1080, frame.getWidth());
        assertEquals(2400, frame.getHeight());
        int y = frame.getHeight() - row.get() / 2;
        // Only the system navigation glyphs. A protected window can yield a
        // solid black fill behind them, not the color drawn under the bars.
        double backdrop = Color.luminance(palette.get());
        int minHundredths = Integer.MAX_VALUE;
        int rawHundredths = Integer.MAX_VALUE;
        boolean masked = false;
        for (int i = 1; i <= 3; i++) {
          int x = frame.getWidth() * i / 4;
          double min = 1.0, max = 0.0;
          for (int dx = -66; dx <= 66; dx += 2) {
            for (int dy = -35; dy <= 35; dy += 2) {
              double luminance = Color.luminance(frame.getPixel(x + dx, y + dy));
              min = Math.min(min, luminance);
              max = Math.max(max, luminance);
            }
          }
          rawHundredths = Math.min(rawHundredths, (int)Math.floor(100 * (max + .05) / (min + .05)));
          double background = Color.luminance(frame.getPixel(x - 63, y));
          double glyph = Math.abs(max - background) >= Math.abs(min - background) ? max : min;
          assertTrue("Missing navigation glyph", Math.abs(glyph - background) > .01);
          if (background == 0.0 && backdrop > 0.0) {
            masked = true;
            background = backdrop;
          }
          int expected = (int)Math.floor(100 * (Math.max(glyph, background) + .05)
              / (Math.min(glyph, background) + .05));
          minHundredths = Math.min(minHundredths, expected);
        }
        Bundle result = new Bundle();
        result.putString("pandoraNavigationContrast", Integer.toString(minHundredths));
        result.putString("pandoraMaskedFrame", Boolean.toString(masked));
        result.putString("pandoraRawFrame", Integer.toString(rawHundredths));
        instrumentation.sendStatus(2, result);
        assertTrue("Navigation row not legible", minHundredths >= 300);
      } finally {
        frame.recycle();
        app.onActivity(SystemFrameTest::verify);
      }
    }
  }
}
