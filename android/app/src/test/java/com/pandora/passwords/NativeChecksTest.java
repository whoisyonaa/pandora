package com.pandora.passwords;

import org.junit.Test;

public final class NativeChecksTest {
  @Test public void autofillFields() { NativeChecks.autofill(); }
  @Test public void atomicStorage() throws Exception { NativeChecks.storage(); }
  @Test public void privateSiteIcons() throws Exception { NativeChecks.icons(); }
  @Test public void boundedSync() throws Exception { NativeChecks.sync(); }
}
