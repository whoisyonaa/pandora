package com.pandora.passwords;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;
import android.os.Bundle;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class CrossDeviceTest {
  @Test public void mergeAfterOfflineEdit() throws Exception {
    Bundle data = InstrumentationRegistry.getArguments();
    assumeTrue("true".equals(data.getString("pandoraResume")));
    assertEquals("true", data.getString("pandoraIsolated"));
    IdentityTest fixture = new IdentityTest();
    fixture.previewOnly();
    fixture.resumeAfterDesktop();
  }
}
