package com.pandora.passwords;

import static org.junit.Assert.*;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Only package- and label-scoped controls on the dedicated empty AVD. */
@SdkSuppress(minSdkVersion = 26)
final class IsolatedPanels {
  private static final String APP = "com.pandora.passwords.preview";
  private static final String FIXTURE = APP + ".test";
  private static final String DOCS = "com.android.documentsui";

  private final Instrumentation runner = InstrumentationRegistry.getInstrumentation();
  private final UiAutomation ui;

  IsolatedPanels() {
    assertEquals(APP, runner.getTargetContext().getPackageName());
    assertEquals(FIXTURE, runner.getContext().getPackageName());
    assertTrue(Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish"));
    assertEquals("true", InstrumentationRegistry.getArguments().getString("pandoraIsolated"));
    ui = runner.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
    AccessibilityServiceInfo info = ui.getServiceInfo();
    info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS |
        AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
    ui.setServiceInfo(info);
  }

  private AccessibilityNodeInfo locate(String owner, String text, boolean partial, long ms) {
    long stop = SystemClock.elapsedRealtime() + ms;
    boolean appSeen = false, docsSeen = false, resolverSeen = false;
    do {
      for (AccessibilityWindowInfo window : ui.getWindows()) {
        AccessibilityNodeInfo root = window.getRoot();
        if (root == null || root.getPackageName() == null) continue;
        String pkg = root.getPackageName().toString();
        appSeen |= APP.equals(pkg);
        docsSeen |= DOCS.equals(pkg);
        resolverSeen |= "com.android.intentresolver".equals(pkg);
        boolean system = "android".equals(owner) &&
            ("android".equals(pkg) || "com.android.systemui".equals(pkg) || APP.equals(pkg));
        if (!system && !owner.equals(pkg)) continue;
        for (AccessibilityNodeInfo candidate : root.findAccessibilityNodeInfosByText(text)) {
          if (!candidate.isVisibleToUser() || candidate.getText() == null) continue;
          if (DOCS.equals(owner) && "pandora-backup-".equals(text) && !candidate.isEditable()) continue;
          String actual = candidate.getText().toString();
          if (partial ? actual.contains(text) : actual.equalsIgnoreCase(text)) return candidate;
        }
      }
      SystemClock.sleep(140);
    } while (SystemClock.elapsedRealtime() < stop);
    fail("Expected fixture control unavailable: " + owner + " app=" + appSeen + " docs=" + docsSeen + " chooser=" + resolverSeen);
    return null;
  }

  private static void click(AccessibilityNodeInfo node) {
    for (int n = 0; node != null && n < 7; n++, node = node.getParent())
      if (node.isEnabled() && node.isClickable() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return;
    fail("Fixture control did not accept a click");
  }

  /**
   * Inspect only the private, locked fixture window. WebView accessibility
   * buttons may use text OR contentDescription and virtual child nodes don't
   * always implement findAccessibilityNodeInfosByText(). Do not dump the tree.
   */
  private static AccessibilityNodeInfo pinButton(AccessibilityNodeInfo node, String name, int depth) {
    if (node == null || depth > 20) return null;
    if (node.isVisibleToUser() && (name.equals(String.valueOf(node.getText())) ||
        name.equals(String.valueOf(node.getContentDescription())))) {
      AccessibilityNodeInfo button = node;
      for (int i = 0; i < 3 && button != null; i++, button = button.getParent()) {
        if (button.isVisibleToUser() && button.isEnabled() && button.isClickable()) return button;
      }
    }
    for (int i = 0; i < node.getChildCount(); i++) {
      AccessibilityNodeInfo result = pinButton(node.getChild(i), name, depth + 1);
      if (result != null) return result;
    }
    return null;
  }

  void eraseLastDigit() {
    long stop = SystemClock.elapsedRealtime() + 9_000;
    do {
      AccessibilityNodeInfo root = ui.getRootInActiveWindow();
      if (root != null && APP.equals(String.valueOf(root.getPackageName()))) {
        AccessibilityNodeInfo erase = pinButton(root, "Стереть", 0);
        AccessibilityNodeInfo confirm = pinButton(root, "Войти", 0);
        if (erase != null && confirm != null && !erase.equals(confirm)) {
          assertTrue("Accessibility backspace", erase.performAction(AccessibilityNodeInfo.ACTION_CLICK));
          return;
        }
      }
      SystemClock.sleep(160);
    } while (SystemClock.elapsedRealtime() < stop);
    fail("Expected fixture control unavailable: pin accessibility controls");
  }

  void chooseFixture() {
    click(locate(APP, FIXTURE, true, 7000));
  }

  void saveEncryptedBackup() {
    // The isolated image uses the AOSP DocumentsUI in English. Never accept
    // replacement or authorization dialogs, only an initial new .pdv save.
    AccessibilityNodeInfo title = locate(DOCS, "pandora-backup-", true, 7000);
    savedName = "pandora-backup-" + SystemClock.elapsedRealtime() + ".pdv";
    android.os.Bundle name = new android.os.Bundle();
    name.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, savedName);
    assertTrue("Only a new fixture document can be saved",
        title.isEditable() && title.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, name));
    locate(DOCS, savedName, false, 1600);
    click(locate(DOCS, "Save", false, 2500));
  }

  private String savedName;

  void openEncryptedBackup() {
    assertNotNull(savedName);
    click(locate(DOCS, savedName, false, 9000));
  }

  private String page(AutofillAuthActivity auth, String js) throws Exception {
    CountDownLatch ready = new CountDownLatch(1);
    AtomicReference<String> value = new AtomicReference<>();
    runner.runOnMainSync(() -> {
      assertFalse(auth.isFinishing());
      auth.getBridge().getWebView().evaluateJavascript(js, result -> {
        value.set(result);
        ready.countDown();
      });
    });
    assertTrue(ready.await(5, TimeUnit.SECONDS));
    return value.get();
  }

  private void waitPage(AutofillAuthActivity auth, String condition, String stage) throws Exception {
    long stop = SystemClock.elapsedRealtime() + 16_000;
    while (SystemClock.elapsedRealtime() < stop) {
      if ("true".equals(page(auth, "Boolean(" + condition + ")"))) return;
      SystemClock.sleep(160);
    }
    fail("Autofill prompt stage: " + stage);
  }

  void verifyAutofill(Context app) throws Exception {
    Instrumentation.ActivityMonitor authStart = runner.addMonitor(AutofillAuthActivity.class.getName(), null, false);
    try {
      app.startActivity(new Intent("com.pandora.passwords.QA_LOGIN")
          .setClassName(FIXTURE, "com.pandora.passwords.FixtureLoginActivity")
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
      locate(FIXTURE, "Pandora fixture: ready", false, 10_000);
      click(locate("android", "Открыть Pandora", false, 10_000));
      Activity activity = runner.waitForMonitorWithTimeout(authStart, 12_000);
      assertTrue("Framework did not open the authenticated dataset", activity instanceof AutofillAuthActivity);
      AutofillAuthActivity auth = (AutofillAuthActivity) activity;
      waitPage(auth, "document.querySelector('.auth-form input[type=password]') && " +
          "document.querySelector('.fill-target code')?.textContent === '" + FIXTURE + "'", "target");
      assertEquals("true", page(auth, """
        (() => {
          const input = document.querySelector('.auth-form input[type=password]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fiction Only • Cedar 4 sunset 6972');
          input.dispatchEvent(new Event('input',{bubbles:true}));
          return true;
        })()
        """));
      waitPage(auth, "document.querySelector('.auth-form button[type=submit]:not(:disabled)')", "master");
      page(auth, "document.querySelector('.auth-form button[type=submit]').click(); void 0");
      waitPage(auth, "document.querySelectorAll('.fill-account').length === 1 && " +
          "document.querySelector('.fill-account strong').textContent === 'Android QA Station'", "bound account");
      // Only approve a dataset for the known synthetic receiver.
      page(auth, "setTimeout(()=>document.querySelector('.fill-account').click(),100); void 0");
      locate(FIXTURE, "Pandora fixture: exact pair and clipboard verified", false, 12_000);
    } finally {
      runner.removeMonitor(authStart);
    }
  }
}
