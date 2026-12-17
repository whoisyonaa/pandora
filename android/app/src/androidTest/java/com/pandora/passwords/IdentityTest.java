package com.pandora.passwords;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.SystemClock;
import android.view.WindowManager;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@org.junit.FixMethodOrder(org.junit.runners.MethodSorters.NAME_ASCENDING)
@RunWith(AndroidJUnit4.class)
public final class IdentityTest {
  private Context context;

  @Before public void previewOnly() {
    context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    assertEquals("com.pandora.passwords.preview", context.getPackageName());
  }

  @Test @SuppressWarnings("deprecation") public void identityAndProtectedSystemService() throws Exception {
    PackageManager pm = context.getPackageManager();
    assertNotNull(pm.getLaunchIntentForPackage(context.getPackageName()));
    if (Build.VERSION.SDK_INT >= 26) {
      ServiceInfo service = pm.getServiceInfo(new ComponentName(context, PandoraAutofillService.class), PackageManager.GET_META_DATA);
      assertTrue(service.exported);
      assertEquals("android.permission.BIND_AUTOFILL_SERVICE", service.permission);
      assertNotNull(service.metaData);
      assertFalse(pm.getActivityInfo(new ComponentName(context, AutofillAuthActivity.class), 0).exported);
    }
  }

  private void isolatedEmulator() {
    assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("pandoraIsolated")));
    assumeTrue(Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish"));
    assumeTrue(!new File(context.getFilesDir(), "vault.pdv").exists());
  }

  private static String js(ActivityScenario<MainActivity> scenario, String script) throws Exception {
    CountDownLatch done = new CountDownLatch(1);
    AtomicReference<String> result = new AtomicReference<>();
    scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script,
      value -> { result.set(value); done.countDown(); }));
    assertTrue(done.await(10, TimeUnit.SECONDS));
    return result.get();
  }

  private static void awaitPage(ActivityScenario<MainActivity> scenario) throws Exception {
    long until = SystemClock.elapsedRealtime() + 15_000;
    while (SystemClock.elapsedRealtime() < until) {
      if ("true".equals(js(scenario, "Boolean(document.querySelector('.auth-card .auth-form'))"))) return;
      SystemClock.sleep(150);
    }
    fail("Preview did not reach the onboarding form");
  }

  @Test public void launchAndKeystorePinRoundTrip() throws Exception {
    isolatedEmulator();
    try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      awaitPage(app);
      app.onActivity(a -> assertTrue((a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0));
      for (String pin : new String[] { "4826", "482605173961" }) {
        // Generated fixture only. Assert a round trip without returning any key to the runner.
        js(app, "window.__qa=null;(async()=>{const n=window.Capacitor.Plugins.PandoraNative;"
          + "if ((await n.status()).pin) throw Error('occupied');"
          + "const k=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));"
          + "try {await n.enrollPin({key:k,keyId:'test-only',pin:'" + pin + "'});"
          + "const r=await n.unlockPin({pin:'" + pin + "'});"
          + "if(r.key!==k||r.attemptsLeft!==5)throw Error('round trip');}"
          + "finally{await n.clearUnlock();}"
          + "window.__qa=!(await n.status()).pin;})().catch(()=>window.__qa=false);void 0");
        long stop = SystemClock.elapsedRealtime() + 15_000;
        String result;
        do { SystemClock.sleep(100); result = js(app, "window.__qa"); }
        while ("null".equals(result) && SystemClock.elapsedRealtime() < stop);
        assertEquals("true", result);
      }
    }
  }

  // The renderer is exercised through the actual packaged WebView. Only the test APK
  // contains this driver, and only a pristine preview emulator is eligible.
  private static void drive(ActivityScenario<MainActivity> app, String steps) throws Exception {
    String code = """
      window.__probe = "running"; window.__phase = "startup";
      (async () => {
        const visible = node => node && node.getClientRects().length && !node.closest("[inert]") && !node.disabled;
        async function wait(phase, read) {
          window.__phase = phase;
          const polls = /^(?:revision-[12]|dav-created|dav-replaced)$/.test(phase) ? 400 : 175;
          for (let i = 0; i < polls; i++) {
            const result = read();
            if (result) return result;
            await new Promise(r => setTimeout(r, 90));
          }
          // Never copy arbitrary UI strings, user content, URL or credentials to the driver.
          if (/^(?:revision-[12]|dav-created|dav-replaced|dav-recheck|dav-available|unchanged|offline-retry-notice)$/.test(phase)) {
            const panel = document.querySelector(".settings");
            const text = panel?.textContent || "";
            const labels = [
              ["Нет связи с сервером", "network"], ["Сервер временно недоступен", "server-unavailable"],
              ["Сервер не подтвердил", "protocol"], ["Нужно внимание", "sync-error"],
              ["Состояние подключения изменилось", "configuration-changed"], ["Сменить подключение?", "confirm-change"],
              ["Обновите приложение", "update-required"], ["Локальные изменения", "pending"],
              ["изменились", "local-change"], ["не удалось", "save-error"], ["хранилище изменилось", "storage-changed"],
              ["Последняя синхронизация:", "completed"], ["Синхронизация…", "running"], ["Сервер доступен.", "preflight"]
            ];
            const visibleState = labels.filter(([word]) => text.toLowerCase().includes(word.toLowerCase())).map(([,name]) => name);
            if (document.querySelector(".sheet")) visibleState.push("dialog");
            if (document.querySelector(".settings-sync")) visibleState.push("form");
            if (document.querySelector(".settings-sync .field-error")) visibleState.push("form-error");
            if (document.querySelector(".pin-grid")) visibleState.push("locked");
            if (!panel) visibleState.push("absent");
            window.__phase = phase + "-" + (visibleState.join("-") || "unknown");
          }
          if (phase === "verified-export") {
            window.__phase += document.querySelector(".pin-grid,.auth-form") ? "-locked" :
              document.hidden ? "-system-panel" : "-" + window.__exportStatus;
          }
          throw new Error();
        }
        async function press(phase, title, scope = "body") {
          const button = await wait(phase, () => [...document.querySelectorAll(scope + " button")]
            .find(b => visible(b) && (b.getAttribute("aria-label") || b.textContent).trim() === title));
          button.scrollIntoView({block:"nearest"});
          button.click();
          await new Promise(r => setTimeout(r, 55));
        }
        async function fill(phase, label, value) {
          const el = await wait(phase, () => [...document.querySelectorAll("label")]
            .find(n => visible(n.control) && n.textContent.trim() === label)?.control);
          const setter = Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set;
          setter.call(el, value);
          el.dispatchEvent(new Event("input",{bubbles:true}));
          await new Promise(r => setTimeout(r,70));
        }
        async function unlock() {
          await wait("keypad", () => visible(document.querySelector(".pin-grid")));
          for (const d of "4726") await press("pin", d, ".pin-grid");
          await press("backspace", "Стереть", ".pin-grid");
          await wait("backspace-count", () => document.querySelectorAll(".pin-dots .on").length === 3);
          await press("pin-last", "6", ".pin-grid");
          await press("signin", "Войти");
          await wait("vault-unlocked", () => visible(document.querySelector(".mob .fab")));
        }
      """ + steps + """
        window.__probe = "done";
      })().catch(() => { window.__probe = "failed"; }); void 0;
      """;
    js(app, code);
    long stop = SystemClock.elapsedRealtime() + 100_000;
    String result;
    do {
      SystemClock.sleep(180);
      result = js(app, "window.__probe");
    } while ("\"running\"".equals(result) && SystemClock.elapsedRealtime() < stop);
    assertEquals("WebView stage: " + js(app, "window.__phase"), "\"done\"", result);
  }

  private static void awaitClipboardWindow(ActivityScenario<MainActivity> app) throws Exception {
    if (Build.VERSION.SDK_INT >= 26) {
      awaitPage(app);
      return;
    }
    // The original API 23/24 system images ship a pre-modules WebView.
    // Native clipboard ownership is independent of renderer compatibility.
    long until = SystemClock.elapsedRealtime() + 18_000;
    while (SystemClock.elapsedRealtime() < until) {
      String state = js(app, "document.getElementById('webview-support') ? 1 : " +
          "(document.querySelector('.auth-card .auth-form') ? 2 : 0)");
      if ("1".equals(state) || "2".equals(state)) {
        checkpoint("1".equals(state) ? "legacy-static-guidance" : "legacy-modern-webview");
        app.onActivity(a -> assertTrue((a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0));
        return;
      }
      SystemClock.sleep(170);
    }
    fail("Neither compatibility guidance nor login UI loaded");
  }

  private ClipboardManager clipboardOnMainThread() {
    // On API 23 ClipboardManager binds a Handler to the calling thread.
    AtomicReference<ClipboardManager> manager = new AtomicReference<>();
    InstrumentationRegistry.getInstrumentation().runOnMainSync(() ->
      manager.set((ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE)));
    return manager.get();
  }

  @Test public void clipboardExpiryClearsTheOwnedValue() throws Exception {
    isolatedEmulator();
    ClipboardManager clipboard = clipboardOnMainThread();
    try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      awaitClipboardWindow(app);
      app.onActivity(a -> {
        try { OwnedClipboard.copy(a, "owned-fixture", 600); }
        catch (Exception e) { fail("Clipboard not available"); }
        ClipData owned = clipboard.getPrimaryClip();
        assertNotNull(owned);
        assertTrue("owned-fixture".contentEquals(owned.getItemAt(0).getText()));
      });
      SystemClock.sleep(1300);
      app.onActivity(a -> {
        ClipData remaining = clipboard.getPrimaryClip();
        if (Build.VERSION.SDK_INT >= 28) assertNull(remaining);
        else assertTrue(remaining == null || remaining.getItemAt(0).getText().length() == 0);
      });
    }
  }

  @Test public void nativeDatasetBindsAnInstalledSigningIdentity() throws Exception {
    isolatedEmulator();
    if (Build.VERSION.SDK_INT < 26) return;
    Context fixture = InstrumentationRegistry.getInstrumentation().getContext();
    AutofillTarget target = AutofillTarget.resolve(context, fixture.getPackageName());
    assertEquals("com.pandora.passwords.preview.test", target.packageName);
    assertTrue(target.signer.matches("[0-9a-f]{64}"));
    try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      awaitPage(app);
      app.onActivity(a -> {
        android.widget.EditText login = new android.widget.EditText(a);
        android.widget.EditText password = new android.widget.EditText(a);
        PandoraAutofillService.Request request = new PandoraAutofillService.Request(
            target, login.getAutofillId(), password.getAutofillId());
        assertTrue(request.valid(a));
        assertNotEquals(request.login, request.password);
        android.app.PendingIntent consent = android.app.PendingIntent.getActivity(a, 203,
            new android.content.Intent(a, AutofillAuthActivity.class),
            android.app.PendingIntent.FLAG_ONE_SHOT | android.app.PendingIntent.FLAG_IMMUTABLE);
        try {
          assertNotNull(request.dataset(a, null, null, consent));
          android.service.autofill.Dataset dataset = request.dataset(a, "qa", "synthetic-only", null);
          android.os.Parcel parcel = android.os.Parcel.obtain();
          try {
            dataset.writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            assertNotNull(android.service.autofill.Dataset.CREATOR.createFromParcel(parcel));
          } finally { parcel.recycle(); }
        } finally { consent.cancel(); }
      });
    }
  }

  private static void checkpoint(String name) {
    android.os.Bundle status = new android.os.Bundle();
    status.putString("pandoraStage", name);
    InstrumentationRegistry.getInstrumentation().sendStatus(2, status);
  }

  /** Only the fixture vault, after a successful restart and before any connection. */
  private static void reviewScreens(ActivityScenario<MainActivity> app) throws Exception {
    PreviewFrames.assertWindow(app, true);
    String locate = """
      if (!document.querySelector(".settings")) await press("fixture-settings", "Настройки", ".tabbar");
      const toggle = await wait("fixture-screen-setting", () => [...document.querySelectorAll(".settings .switch-row")]
        .find(s => s.querySelector(".switch-label")?.innerText === "Скрывать от снимков экрана")?.control);
      await wait("fixture-setting-ready", () => visible(toggle));
      """;
    String settle = """
      await wait("fixture-stable", () => !document.querySelector(".sheet,.editor,.toasts > *") && document.fonts.status === "loaded");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (document.hidden || [...document.querySelectorAll("input,textarea")].some(e =>
          e.type !== "checkbox" && e.value && !(e.value === "pandora-vault.v2.pdv" && e.labels?.[0]?.textContent === "Файл на сервере")) ||
          /Synthetic-Only|Fiction Only|QA-code-|fixture-password|pdv1_|10[.]0[.]2[.]2/.test(document.body.innerText)) throw new Error();
      """;
    byte[] settings, vault;
    try {
      drive(app, locate + """
        if (!toggle.checked) throw new Error();
        toggle.scrollIntoView({block: "nearest"});
        toggle.click();
        await wait("fixture-screen-allowed", () => visible(toggle) && !toggle.checked);
        document.querySelector(".mob-page-body").scrollTop = 0;
        """ + settle);
      checkGeometry(app, "fixture-settings");
      settings = PreviewFrames.read(app);
      drive(app, """
        await press("fixture-vault", "Пароли", ".tabbar");
        await wait("only-fixtures", () => document.querySelectorAll(".entry-row").length === 2 &&
          document.body.innerText.includes("Android QA Station") && document.body.innerText.includes("Selected QA"));
        """ + settle);
      checkGeometry(app, "fixture-vault");
      vault = PreviewFrames.read(app);
    } finally {
      drive(app, locate + """
        if (!toggle.checked) { toggle.scrollIntoView({block: "nearest"}); toggle.click(); }
        await wait("fixture-screen-protected", () => visible(toggle) && toggle.checked);
        await press("fixture-vault-return", "Пароли", ".tabbar");
        await wait("fixture-vault-visible", () => visible(document.querySelector(".mob .fab")));
        """);
      PreviewFrames.assertWindow(app, true);
    }
    PreviewFrames.send("settings", settings);
    PreviewFrames.send("vault", vault);
    checkpoint("two-frames-screen-protection-restored");
  }

  private void checkWorker(ActivityScenario<MainActivity> app) throws Exception {
    String[] assets = context.getAssets().list("public/assets");
    assertNotNull(assets);
    String workerName = null;
    for (String name : assets) {
      if (!name.matches("vault-kdf[.]worker-[a-zA-Z0-9_-]+[.]js")) continue;
      assertNull(workerName);
      workerName = name;
    }
    assertNotNull(workerName);
    drive(app, """
      window.__phase = "isolated-worker";
      async function verifyBrowser(name) {
        const worker = new Worker(new URL("./assets/" + name, document.baseURI), { type:"module" });
        let timer;
        try {
          const bytes = await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Worker timed out")), 20000);
            worker.onerror = () => reject(new Error("Worker unavailable"));
            let sent = false;
            worker.onmessage = ({data}) => {
              if (data === "ready" && !sent) {
                sent = true;
                const password = new TextEncoder().encode("Pandora KDF diagnostic / 1");
                worker.postMessage({ password, m:19456, t:2, p:1, salt:"AAECAwQFBgcICQoLDA0ODw==" }, [password.buffer]);
                if (password.byteLength !== 0) reject(new Error("No transfer"));
              } else if (sent && data instanceof Uint8Array && data.length === 32) resolve(data);
              else reject(new Error("Unexpected reply"));
            };
          });
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
          bytes.fill(0);
          return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") ===
            "9bead3f927936c0aefc176b8c584af8bd4ce2b239432af839cbf936ebc2f5253";
        } finally { clearTimeout(timer); worker.terminate(); }
      }
      if (!await verifyBrowser("__WORKER_NAME__")) throw new Error();
      """.replace("__WORKER_NAME__", workerName));
    checkpoint("verified-dedicated-worker");
  }

  private static void checkNativeIcon(ActivityScenario<MainActivity> app, FixtureTls tls) throws Exception {
    String data = tls.readIcon();
    assertTrue(data.length() <= 180_000 && data.matches("[A-Za-z0-9+/]+={0,2}"));
    drive(app, """
      const image = new Image();
      image.src = "data:image/x-icon;base64,QA_IMAGE";
      await wait("native-ico-decode", () => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
      """.replace("QA_IMAGE", data));
    checkpoint("native-ico-request-and-decode");
  }

  private void syncLoopback(ActivityScenario<MainActivity> app, FixtureTls tls) throws Exception {
    drive(app, """
      await press("sync-tab", "Настройки", ".tabbar");
      const config = await wait("sync-provider-menu", () => {
        if (visible(document.querySelector(".settings-sync"))) return {alreadyOpen: true};
        return [...document.querySelectorAll(".settings button")].find(b =>
          visible(b) && ["Другой сервер", "Other server"].includes(b.textContent.trim()));
      });
      if (!config.alreadyOpen) {
        config.scrollIntoView({block: "nearest"});
        config.click();
      }
      await press("provider", "Локальный сервер", ".settings-sync");
      await fill("address", "Адрес сервера", "10.0.2.2:QA_PORT");
      await fill("token", "Токен устройства", "QA_TOKEN");
      await press("probe", "Проверить связь");
      await wait("checked-read-only", () => document.querySelector(".sync-check")?.innerText.includes("Сервер доступен."));
      await press("connect", "Подключить и синхронизировать");
      await wait("revision-1", () => document.querySelector(".settings")?.innerText.includes("Ревизия 1"));
      """.replace("QA_PORT", tls.port).replace("QA_TOKEN", tls.token));
    checkpoint("https-first-revision");
    checkGeometry(app, "connected");
    drive(app, """
      await press("vault-after-sync", "Пароли", ".tabbar");
      await press("network-entry", "Новая запись");
      await fill("new-title", "Название", "Network QA Station");
      await fill("new-secret", "Пароль", "Synthetic-Network-Only");
      await press("network-save", "Готово", ".editor");
      await wait("network-visible", () => document.querySelector(".screen")?.innerText.includes("Network QA Station"));
      await press("network-back", "Назад");
      await press("sync-after-change", "Синхронизировать", ".mob-head");
      await press("server-state", "Настройки", ".tabbar");
      await wait("revision-2", () => document.querySelector(".settings")?.innerText.includes("Ревизия 2"));
      """);
    String before = PandoraFilesPlugin.forContext(context).read();
    assertNotNull(before);
    drive(app, """
      await press("sync-read", "Синхронизировать", ".settings");
      await wait("unchanged", () => document.body.innerText.includes("Синхронизировано, изменений нет"));
      """);
    assertTrue("Repeated sync rewrote the local vault", before.equals(PandoraFilesPlugin.forContext(context).read()));
    checkpoint("https-unchanged-no-disk-write");
    drive(app, """
      await press("vault-after-get", "Пароли", ".tabbar");
      await press("smart-restored", "QA Stations", ".chips");
      await wait("smart-grown", () => document.querySelectorAll(".entry-row").length === 2 &&
        !document.body.innerText.includes("Selected QA") && document.body.innerText.includes("Network QA Station"));
      await press("smart-reset", "Все", ".chips");
      """);
    checkpoint("https-conditional-write-and-readback");
  }

  // Exercise one real rotation of this activity only. Never change the system's
  // rotation preference or rely on another app, screenshots, or persisted input.
  private static void rotateCsv(ActivityScenario<MainActivity> app) throws Exception {
    AtomicReference<Integer> previous = new AtomicReference<>();
    app.onActivity(activity -> previous.set(activity.getRequestedOrientation()));
    try {
      app.onActivity(activity -> activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE));
      drive(app, """
        await wait("csv-landscape", () => {
          if (innerWidth <= innerHeight || !document.querySelector(".mob")) return false;
          const selected = document.querySelectorAll(".sheet .reader-row input:checked");
          const body = document.querySelector(".sheet-body");
          const action = document.querySelector(".sheet-foot .review-result .btn");
          const box = action?.getBoundingClientRect();
          return selected.length === 1 && body?.clientHeight >= 64 && box && box.height >= 44 &&
            box.bottom <= innerHeight + 1 && box.top >= body.getBoundingClientRect().bottom - 1 &&
            action.textContent.includes("Добавить записи · 1") && action.scrollWidth <= action.clientWidth + 1;
        });
        """);
      checkGeometry(app, "csv-landscape");
    } finally {
      app.onActivity(activity -> activity.setRequestedOrientation(previous.get()));
    }
    drive(app, """
      await wait("csv-back-to-portrait", () => innerHeight > innerWidth &&
        document.querySelectorAll(".sheet .reader-row input:checked").length === 1 &&
        document.querySelector(".sheet-foot .review-result .btn")?.textContent.includes("Добавить записи · 1"));
      """);
    checkGeometry(app, "csv-portrait");
    checkpoint("csv-rotation-and-return");
  }

  private static void checkGeometry(ActivityScenario<MainActivity> app, String page) throws Exception {
    assertEquals("WebView bounds: " + page, "true", js(app, """
      (() => {
        if (document.documentElement.scrollWidth > innerWidth + 1) return false;
        const content = document.querySelectorAll('.mob-page-body,.screen-body,.editor,.auth-card,.pin-grid,.sheet-body');
        return [...content].filter(n=>n.clientWidth && !n.closest('[inert]')).every(n => n.scrollWidth <= n.clientWidth + 1);
      })()
      """));
  }

  // Blink requires a real user gesture for file inputs. Dispatch only inside
  // our foreground WebView after matching and hit-testing the expected button.
  private static void chooseArchive(ActivityScenario<MainActivity> app) throws Exception {
    SystemClock.sleep(360);
    org.json.JSONArray coordinates = new org.json.JSONArray(js(app, """
      (() => {
        const el = [...document.querySelectorAll('.sheet button')].find(b => b.textContent.trim() === 'Выбрать файл');
        if (!el || el.disabled || el.closest('[inert]')) return [];
        const box = el.getBoundingClientRect(), x = box.left + box.width/2, y = box.top + box.height/2;
        if (document.elementFromPoint(x,y)?.closest('button') !== el) return [];
        return [x/innerWidth, y/innerHeight];
      })()
      """));
    assertEquals("Fixture file button not available", 2, coordinates.length());
    float x = (float) coordinates.getDouble(0), y = (float) coordinates.getDouble(1);
    assertTrue(x > 0 && y > 0 && x < 1 && y < 1);
    long down = SystemClock.uptimeMillis();
    for (int action : new int[] {android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP}) {
      app.onActivity(activity -> {
        android.webkit.WebView view = activity.getBridge().getWebView();
        assertTrue(view.hasWindowFocus());
        android.view.MotionEvent tap = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
            x * view.getWidth(), y * view.getHeight(), 0);
        tap.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
        try { assertTrue(view.dispatchTouchEvent(tap)); } finally { tap.recycle(); }
      });
      SystemClock.sleep(70);
    }
  }

  @androidx.test.filters.SdkSuppress(minSdkVersion = 26)
  private void exercisePanels(ActivityScenario<MainActivity> app) throws Exception {
    IsolatedPanels panels = new IsolatedPanels();
    drive(app, """
      await press("open-settings", "Настройки", ".tabbar");
      await wait("autofill-registered",()=>visible(document.querySelector(".fill-active")));
      """);
    checkGeometry(app, "settings");
    drive(app, """
      const choose = await wait("target-picker", () => [...document.querySelectorAll(".fill-setup button")]
        .find(b => visible(b) && b.textContent.trim() === "Связать приложение"));
      choose.scrollIntoView({block:"center"});
      setTimeout(() => choose.click(), 180);
      """);
    panels.chooseFixture();
    drive(app, """
      const account = await wait("bind-fixture", () => document.querySelector(".fill-target code")?.textContent ===
        "com.pandora.passwords.preview.test" && [...document.querySelectorAll(".fill-account")]
          .find(b => visible(b) && b.querySelector("strong")?.textContent === "Android QA Station"));
      account.click();
      await press("confirm-binding", "Связать");
      await wait("binding-saved", () => document.querySelector(".fill-binding code")?.textContent ===
        "com.pandora.passwords.preview.test" && !document.querySelector(".sheet"));
      const save = await wait("backup-chooser", () => [...document.querySelectorAll(".settings button")]
        .find(b => visible(b) && b.textContent.trim() === "Сохранить"));
      // A short-lived toast may disappear between the system file picker returning
      // and the next WebView handshake. Record only a known status, never field text.
      window.__exportStatus = "waiting";
      const watch = new MutationObserver(() => {
        const note = document.querySelector(".toasts")?.textContent || "";
        for (const [label, code] of [
          ["Зашифрованная копия сохранена", "verified"],
          ["Начните экспорт заново", "session-changed"],
          ["Не удалось подтвердить экспорт", "file-not-verified"],
          ["Выберите файл ещё раз", "ticket-expired"]
        ]) {
          if (note.includes(label)) { window.__exportStatus = code; watch.disconnect(); break; }
        }
      });
      watch.observe(document.body,{subtree:true,childList:true,characterData:true});
      save.scrollIntoView({block:"center"});
      setTimeout(() => save.click(), 180);
      """);
    panels.saveEncryptedBackup();
    drive(app, """
      await wait("verified-export", () => window.__exportStatus === "verified");
      await press("import-pdv", "Импортировать", ".settings");
      const open = await wait("open-picker", () => [...document.querySelectorAll(".sheet button")]
        .find(b => visible(b) && b.textContent.trim() === "Выбрать файл"));
      open.scrollIntoView({block:"center"});
      """);
    checkpoint("saf-encrypted-export-readback");
    chooseArchive(app);
    panels.openEncryptedBackup();
    drive(app, """
      await fill("archive-passphrase", "Мастер-пароль копии", "Fiction Only • Cedar 4 sunset 6972");
      await press("archive-open", "Проверить копию", ".sheet");
      const selected = await wait("archive-account", () => [...document.querySelectorAll(".reader-row")]
        .find(b => b.querySelector(".reader-main b")?.innerText === "Selected QA"));
      selected.querySelector("input[type=checkbox]").click();
      await press("restore-selected", "Создать копии · 1");
      await wait("restored", () => document.body.innerText.includes("Создано копий: 1") && !document.querySelector(".sheet"));
      await press("vault-tab", "Пароли", ".tabbar");
      await press("lock-before-fill", "Заблокировать");
      await wait("locked-for-fill", () => visible(document.querySelector(".pin-grid")));
      """);
    checkpoint("saf-archive-selective-restore");
    panels.verifyAutofill(context);
    checkpoint("autofill-exact-pair-clipboard-unchanged");
  }

  // Test APK assets only. Route the original writer's opaque output through the
  // same file chooser, Argon2/PBKDF2 and review UI as a user-supplied archive.
  private static void previewOriginal(ActivityScenario<MainActivity> app, boolean old) throws Exception {
    Context tests = InstrumentationRegistry.getInstrumentation().getContext();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try (InputStream in = tests.getAssets().open("pandora-1980b96.synthetic.json")) {
      byte[] block = new byte[4096];
      int n;
      while ((n = in.read(block)) != -1) {
        assertTrue(out.size() + n <= 32 * 1024);
        out.write(block, 0, n);
      }
    }
    String payload = new org.json.JSONObject(out.toString("UTF-8")).getJSONObject(old ? "legacy" : "local").toString();
    drive(app, """
      const legacy = __OLD__;
      if (legacy) await press("legacy-dialog", "Импортировать", ".settings");
      else await press("release-dialog", "Проверить копию .pdv");
      const file = await wait("original-chooser", () => document.querySelector(".sheet input[type=file]"));
      const transfer = new DataTransfer();
      transfer.items.add(new File([__ORIGINAL__], legacy ? "qa-v0.pandora" : "qa-v1.pdv", {type:"application/octet-stream"}));
      file.files = transfer.files;
      file.dispatchEvent(new Event("change",{bubbles:true}));
      await fill("original-passphrase", "Мастер-пароль копии", "  Synthetic only • café 7410  ");
      await press("original-preview", "Проверить копию", ".sheet");
      await wait("original-records", () => {
        const items = [...document.querySelectorAll(".sheet .archive-row")];
        return items.length === (legacy ? 1 : 3) &&
          items.some(item => item.querySelector(".reader-main b")?.textContent === (legacy ? "Vega 0.x QA" : "Orion 1.0 QA")) &&
          items.every(item => !item.querySelector("input:checked") && !item.innerText.includes("Complex-QA") &&
              !item.innerText.includes("@example.test")) &&
          !document.querySelector(".sheet input[type=password]");
      });
      if (legacy) {
        document.querySelector(".archive-choice input").click();
        const recovery = await wait("legacy-folders", () => document.querySelector(".restore-folders input:not(:checked)"));
        recovery.click();
        await wait("legacy-confirm-folder", () => recovery.checked && document.querySelector(".restore-folders")?.textContent.includes("Новых папок: 1"));
        document.querySelector(".archive-choice input").click();
        await wait("legacy-forget-selection", () => !document.querySelector(".restore-folders"));
      }
      await press("original-close", "Закрыть", ".reader-actions");
      await wait("original-dismissed", () => !document.querySelector(".sheet"));
      """.replace("__OLD__", Boolean.toString(old)).replace("__ORIGINAL__", org.json.JSONObject.quote(payload)));
    checkpoint(old ? "preview-original-legacy" : "preview-original-release");
  }

  @Test public void zVaultSurvivesRecreationAndFourDigitPin() throws Exception {
    isolatedEmulator();
    try (FixtureTls tls = FixtureTls.forRun();
         ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      awaitPage(app);
      checkGeometry(app, "welcome");
      app.onActivity(activity -> {
        android.view.View parent = (android.view.View) activity.getBridge().getWebView().getParent();
        assertTrue("Opaque native frame required", parent.getBackground() instanceof android.graphics.drawable.ColorDrawable);
        int color = ((android.graphics.drawable.ColorDrawable)parent.getBackground()).getColor();
        assertEquals(0xff0c0c0d, color);
        androidx.core.view.WindowInsetsControllerCompat controller =
            androidx.core.view.WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView());
        assertFalse(controller.isAppearanceLightStatusBars());
        if (Build.VERSION.SDK_INT >= 26)
          assertEquals(MainActivity.lightNavigation(activity), controller.isAppearanceLightNavigationBars());
        assertTrue((activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0);
      });
      checkWorker(app);
      previewOriginal(app, false);
      assertFalse(new File(context.getFilesDir(), "vault.pdv").exists());
      drive(app, """
        await fill("master", "Мастер-пароль", "Fiction Only • Cedar 4 sunset 6972");
        await fill("confirm", "Ещё раз", "Fiction Only • Cedar 4 sunset 6972");
        await press("create", "Создать");
        await fill("setup-pin", "PIN, от 4 до 12 цифр", "4726");
        await fill("confirm-pin", "Повторите PIN", "4726");
        await press("activate", "Включить", ".sheet");
        await wait("onboarding-complete", () => !document.querySelector(".sheet"));
        await press("new", "Новая запись");
        await fill("name", "Название", "Android QA Station");
        await fill("domain", "Сайт", "microsoft.com");
        await wait("icons-opt-in", () => visible(document.querySelector(".editor .icon-opt-in")));
        await fill("username", "Логин", "demo@example.test");
        await fill("password", "Пароль", "  Synthetic-Only • Windows and Android  ");
        await press("codes-dialog", "Добавить коды");
        await fill("codes", "Коды", "QA-code-one\\nQA-code-two");
        await press("codes-add", "Добавить в запись", ".sheet");
        await wait("codes-added", () => !document.querySelector(".sheet") && document.querySelector(".code-copy")?.innerText.includes("2 из 2"));
        await press("save", "Готово", ".editor");
        await wait("website-normalized", () => document.querySelector(".screen")?.innerText.includes("microsoft.com"));
        await press("verify-url", "Изменить");
        await wait("stored-https", () => document.querySelector(".editor input[inputmode=url]")?.value === "https://microsoft.com/");
        await press("leave-editor", "Готово", ".editor");
        const codes = await wait("codes-list", () => [...document.querySelectorAll(".code-head")].find(visible));
        codes.click();
        await wait("masked", () => document.querySelectorAll(".code-item").length === 2 && !document.body.innerText.includes("QA-code-"));
        await press("reveal-1", "Показать код 1");
        await wait("reveal-only-1", () => document.body.innerText.includes("QA-code-one") && !document.body.innerText.includes("QA-code-two"));
        await press("mark", "Отметить код 1 использованным");
        await press("confirm-used", "Отметить использованным");
        await wait("used", () => document.querySelector(".code-head")?.innerText.includes("1 из 2") && !document.querySelector(".sheet"));
        await press("go-back", "Назад");
        await press("lock", "Заблокировать");
        await unlock();
        await wait("readback", () => document.querySelector(".entry-row")?.innerText.includes("Android QA Station"));
        await press("generator", "Генератор", ".tabbar");
        await fill("rule-host", "Правило для сайта", "microsoft.com");
        await press("rule-save", "Запомнить правило");
        await wait("rule-read", () => document.body.innerText.includes("Обновить правило"));
        await fill("rule-clear", "Правило для сайта", "");
        await press("rule-picker", "Сохранённые правила: 1", ".generator");
        await fill("rule-filter", "Найти домен", "micro");
        await press("rule-open", "microsoft.com", ".sheet");
        await wait("rule-loaded", () => !document.querySelector(".sheet") && document.body.innerText.includes("Обновить правило"));
        await press("import-settings", "Настройки", ".tabbar");
        """);
      previewOriginal(app, true);
      drive(app, """
        await press("import-dialog", "Импортировать");
        const file = await wait("csv-file", () => document.querySelector(".sheet input[type=file]"));
        const transfer = new DataTransfer();
        const rows = ["name,url,username,password,note", "Selected QA,,a,fixture-password,",
          "Omitted QA,,b,fixture-other," + "x".repeat(65537)];
        transfer.items.add(new File([rows.join("\\r\\n")], "fixture.csv", {type:"text/csv"}));
        file.files = transfer.files;
        file.dispatchEvent(new Event("change",{bubbles:true}));
        const csv = await wait("csv-preview", () => document.querySelectorAll(".reader-row[data-status=new] input:checked").length === 2 &&
            document.querySelectorAll(".reader-row[data-status=new] input:checked"));
        await press("csv-hint", "Уточнить аккаунт: строка 2", ".sheet");
        await wait("csv-login-only", () => document.querySelector(".csv-row .archive-id")?.textContent.includes("Логин: a") &&
          !document.querySelector(".sheet").innerText.includes("fixture-password"));
        await press("csv-hide", "Скрыть аккаунт: строка 2", ".sheet");
        csv[1].click();
        await wait("csv-visible-action", () => {
          const button = document.querySelector(".sheet-foot .review-result .btn");
          const box = button?.getBoundingClientRect();
          return box && box.bottom <= innerHeight + 1 && button.scrollWidth <= button.clientWidth + 1;
        });
        """);
      if (tls != null && Build.VERSION.SDK_INT >= 26 &&
          "true".equals(InstrumentationRegistry.getArguments().getString("pandoraPanels"))) rotateCsv(app);
      drive(app, """
        await press("csv-apply", "Добавить записи · 1");
        await wait("csv-done", () => !document.querySelector(".sheet"));
        await press("confirm-list", "Пароли", ".tabbar");
        await wait("selected-only", () => document.body.innerText.includes("Selected QA") && !document.body.innerText.includes("Omitted QA"));
        await press("smart-new", "Подборки", ".chips");
        await fill("smart-name", "Название подборки", "QA Stations");
        await fill("smart-query", "Поисковый запрос", "Station");
        await wait("smart-preview", () => document.querySelector(".sheet")?.innerText.includes("Сейчас подходит: 1"));
        const pinFilter = await wait("smart-pin", () => [...document.querySelectorAll(".sheet .switch-row")]
          .find(el => el.querySelector(".switch-label")?.textContent === "Закрепить на этом устройстве")?.querySelector("input"));
        pinFilter.click();
        await wait("smart-pinned-checked", () => pinFilter.checked);
        await press("smart-save", "Сохранить подборку", ".sheet");
        await wait("smart-result", () => !document.querySelector(".sheet") &&
          document.querySelectorAll(".entry-row").length === 1 && document.querySelector(".entry-row")?.innerText.includes("Android QA Station") &&
          document.querySelector(".chip[aria-pressed=true][data-pinned]")?.innerText === "QA Stations");
        await press("smart-reset", "Все", ".chips");
        await wait("smart-complete", () => document.querySelectorAll(".entry-row").length === 2);
        """);
      checkpoint("smart-filter-preview");
      if (tls != null && Build.VERSION.SDK_INT >= 26 &&
          "true".equals(InstrumentationRegistry.getArguments().getString("pandoraPanels"))) {
        // Real lifecycle and elapsed wall time: JS timers may pause with WebView.
        app.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
        SystemClock.sleep(15_750);
        app.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
        drive(app, """
          await wait("background-grace-lock", () => visible(document.querySelector(".pin-grid"))
            && !document.body.innerText.includes("Android QA Station"));
          """);
        checkpoint("background-resume-locked");
      } else {
        drive(app, """
          await press("lock-before-restart", "Заблокировать");
          await wait("pad-before-restart", () => visible(document.querySelector(".pin-grid")));
          """);
      }
      checkGeometry(app, "PIN");
      if (tls != null && Build.VERSION.SDK_INT >= 26 &&
          "true".equals(InstrumentationRegistry.getArguments().getString("pandoraPanels"))) {
        IsolatedPanels keypad = new IsolatedPanels();
        drive(app, """
          await wait("pad-targets", () => {
            const buttons = [...document.querySelectorAll(".pin-grid button, .pin-confirm")];
            return buttons.length >= 12 && buttons.every(button => {
              const box = button.getBoundingClientRect();
              return box.width >= 44 && box.height >= 44 && (button.getAttribute("aria-label") || button.textContent).trim();
            });
          });
          for (const d of "063975174826") await press("pad-enter", d, ".pin-grid");
          await wait("masked-twelve", () => document.querySelector('.pin-dots[role="status"]')?.getAttribute("aria-label") === "Введено цифр: 12");
          document.querySelector(".pin-confirm").scrollIntoView({block:"nearest"});
          """);
        keypad.eraseLastDigit();
        drive(app, """
          await wait("accessibility-delete", () => document.querySelectorAll(".pin-dots .on").length === 11);
          for (let i = 0; i < 11; i++) await press("pad-erase", "Стереть", ".pin-grid");
          await wait("pad-cleared", () => document.querySelector(".pin-confirm")?.disabled &&
            document.querySelector(".pin-grid [aria-label='Стереть']")?.disabled);
          """);
        checkpoint("accessibility-delete-twelve");
      }
      String sealed = PandoraFilesPlugin.forContext(context).read();
      assertNotNull(sealed);
      assertTrue(sealed.contains("pandora-vault"));
      for (String secret : new String[] {"Synthetic-Only", "demo@example.test", "Android QA Station", "microsoft.com", "Fiction Only", "QA-code", "Selected QA", "fixture-password"})
        assertFalse("Plaintext in local envelope", sealed.contains(secret));
      app.recreate();
      long stop = SystemClock.elapsedRealtime() + 25_000;
      while (SystemClock.elapsedRealtime() < stop) {
        if ("true".equals(js(app, "Boolean(document.querySelector('.pin-grid'))"))) break;
        SystemClock.sleep(180);
      }
      drive(app, """
        await unlock();
        await wait("reopen", () => document.body.innerText.includes("Android QA Station") && document.body.innerText.includes("Selected QA"));
        """);
      checkGeometry(app, "vault");
      checkpoint("webview-recreated-pins-codes-rule-csv");
      if (tls != null && "true".equals(InstrumentationRegistry.getArguments().getString("pandoraVisual"))) reviewScreens(app);
      if (tls != null) { checkNativeIcon(app, tls); syncLoopback(app, tls); }
      if (Build.VERSION.SDK_INT >= 26 && "true".equals(InstrumentationRegistry.getArguments().getString("pandoraPanels"))) {
        exercisePanels(app);
      } else drive(app, """
        await press("end-locked", "Заблокировать");
        await wait("lock-complete", () => visible(document.querySelector(".pin-grid")));
        """);
    }
  }

  // A second instrumentation process starts after a real desktop client has
  // edited the same account and the disposable TLS listener has stopped.
  void resumeAfterDesktop() throws Exception {
    // The follow-up also verifies changing provider after the paired local transfer.
    assertTrue(Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish"));
    try (FixtureTls tls = FixtureTls.forRun();
         ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      assertNotNull(tls);
      long until = SystemClock.elapsedRealtime() + 20_000;
      while (SystemClock.elapsedRealtime() < until) {
        if ("true".equals(js(app, "Boolean(document.querySelector('.pin-grid'))"))) break;
        SystemClock.sleep(120);
      }
      drive(app, """
        await unlock();
        const card = await wait("offline-cache", () => [...document.querySelectorAll(".entry-row")]
          .find(r => visible(r) && r.querySelector(".entry-title")?.innerText === "Network QA Station"));
        card.click();
        await press("edit-offline", "Изменить");
        await fill("phone-title", "Название", "Mobile QA title");
        await fill("phone-login", "Логин", "mobile@example.test");
        await fill("phone-notes", "Заметка", "Phone note survives");
        await press("save-offline", "Готово", ".editor");
        await wait("phone-save", () => document.querySelector(".screen .detail")?.innerText.includes("Mobile QA title"));
        await press("offline-back", "Назад");
        await press("offline-state", "Настройки", ".tabbar");
        await press("offline-sync", "Синхронизировать", ".settings");
        await wait("offline-visible", () => document.querySelector(".settings")?.innerText.includes("Нужно внимание"));
        await wait("offline-retry-notice", () => ["Есть локальные изменения", "при восстановлении связи"].every(
          part => document.querySelector(".sync-check.is-pending")?.innerText.includes(part)));
        """);
      checkpoint("offline-edit-preserved");
      tls.awaitServer();
      drive(app, """
        await press("online", "Синхронизировать", ".settings");
        await wait("conflict-fields", () => document.querySelectorAll(".conflict-field").length === 2);
        const block = document.querySelector(".conflict-block");
        if (!block || block.innerText.includes("mobile@example.test") || block.innerText.includes("windows@example.test")) throw Error();
        for (const [field, index] of [["Название",0],["Логин",1]]) {
          const pair = [...document.querySelectorAll(".conflict-field")].find(f => f.querySelector("legend")?.textContent === field);
          if (!pair) throw Error();
          pair.querySelectorAll("input[type=radio]")[index].click();
          await new Promise(r => setTimeout(r, 80));
        }
        """);
      checkGeometry(app, "field conflict");
      drive(app, """
        await press("apply-merge", "Применить выбор", ".sheet");
        await wait("merged", () => !document.querySelector(".sheet") &&
          document.querySelector(".settings")?.innerText.includes("Последняя синхронизация:"));
        await press("merged-list", "Пароли", ".tabbar");
        await wait("legacy-arrived", () => document.body.innerText.includes("Legacy QA"));
        await wait("smart-still-pinned", () => document.querySelector(".chip[data-pinned]")?.innerText === "QA Stations");
        await press("smart-after-merge", "QA Stations", ".chips");
        await wait("smart-shrunk", () => document.querySelectorAll(".entry-row").length === 1 &&
          document.querySelector(".entry-row")?.innerText.includes("Android QA Station"));
        await press("smart-reset-again", "Все", ".chips");
        async function open(title) {
          const row = await wait("open-merged", () => [...document.querySelectorAll(".entry-row")]
            .find(r => visible(r) && r.querySelector(".entry-title")?.innerText === title));
          row.click();
          await wait("read-merged", () => document.querySelector(".screen .detail h2")?.textContent === title);
        }
        await open("Mobile QA title");
        await wait("combined-content", () => ["windows@example.test", "bridge.example.test", "Phone note survives"].every(
          part => document.querySelector(".screen .detail")?.innerText.includes(part)));
        await press("back-to-accounts", "Назад");
        await open("Android QA Station");
        await wait("second-code-used", () => document.querySelector(".screen .code-head")?.innerText.includes("0 из 2"));
        await press("after-2fa", "Назад");
        """);
      checkpoint("field-merge-legacy-and-code-ledger");
      checkAlternateDav(app);
      drive(app, """
        await press("final-lock", "Заблокировать");
        await wait("secure-end", () => visible(document.querySelector(".pin-grid")));
        """);
      checkpoint("dav-create-replace-and-read");
    }
  }

  /** Test-only secondary route; same ephemeral certificate, separate credentials and socket. */
  private static void checkAlternateDav(ActivityScenario<MainActivity> app) throws Exception {
    String port = InstrumentationRegistry.getArguments().getString("pandoraDavPort", "");
    String secret = InstrumentationRegistry.getArguments().getString("pandoraDavSecret", "");
    assertTrue(port.matches("[0-9]{4,5}") && Integer.parseInt(port) > 1024 && Integer.parseInt(port) < 65536);
    assertTrue(secret.matches("[a-f0-9]{40}"));
    drive(app, """
      await press("dav-settings", "Настройки", ".tabbar");
      const edit = await wait("dav-edit", () => {
        const host = [...document.querySelectorAll(".settings-line-title")].find(n => n.textContent === "Локальный сервер");
        return [...(host?.closest(".settings-line")?.querySelectorAll("button") ?? [])]
          .find(b => visible(b) && b.textContent === "Изменить");
      });
      edit.click();
      await press("dav-provider", "WebDAV", ".settings-sync");
      const pass = await wait("dav-clean", () => document.querySelector(".settings-sync input[type=password]"));
      if (pass.value !== "") throw Error();
      await fill("dav-address", "Адрес WebDAV", "https://10.0.2.2:QA_DAV_PORT/dav");
      await fill("dav-login", "Логин", "qa-phone");
      await fill("dav-password", "Пароль приложения", "preview-é-QA_DAV_SECRET");
      await fill("dav-name", "Файл на сервере", "Архив QA/копия 1.pdv");
      await press("dav-test", "Проверить связь", ".settings-sync");
      await wait("dav-available", () => document.querySelector(".sync-check")?.innerText.includes("Сервер доступен."));
      await press("dav-connect", "Подключить и синхронизировать", ".settings-sync");
      await wait("dav-created", () => !document.querySelector(".settings-sync") &&
        document.querySelector(".settings")?.innerText.includes("копия 1.pdv") &&
        document.querySelector(".settings")?.innerText.includes("Последняя синхронизация:"));
      """.replace("QA_DAV_PORT", port).replace("QA_DAV_SECRET", secret));
    drive(app, """
      await press("dav-list", "Пароли", ".tabbar");
      await press("dav-new", "Новая запись");
      await fill("dav-title", "Название", "WebDAV only QA");
      await fill("dav-secret", "Пароль", "Archive QA only • 479 pine");
      await press("dav-save", "Готово", ".editor");
      await wait("dav-item", () => document.querySelector(".screen .detail")?.innerText.includes("WebDAV only QA"));
      await press("dav-back", "Назад");
      await press("dav-publish", "Синхронизировать", ".mob-head");
      await press("dav-state", "Настройки", ".tabbar");
      await wait("dav-replaced", () => document.querySelector(".settings")?.innerText.includes("Последняя синхронизация:"));
      await press("dav-recheck", "Синхронизировать", ".settings");
      await wait("dav-no-change", () => document.body.innerText.includes("Синхронизировано, изменений нет"));
      await press("dav-done", "Пароли", ".tabbar");
      """);
  }

  @Test public void clipboardExpiryHonorsNewOwner() throws Exception {
    isolatedEmulator();
    ClipboardManager clipboard = clipboardOnMainThread();
    try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
      awaitClipboardWindow(app);
      app.onActivity(a -> {
        try { OwnedClipboard.copy(a, "synthetic-only", 450); }
        catch (Exception e) { fail("Copy refused"); }
        clipboard.setPrimaryClip(ClipData.newPlainText("Synthetic replacement", "newer synthetic value"));
      });
      SystemClock.sleep(1200);
      app.onActivity(a -> {
        assertNotNull(clipboard.getPrimaryClip());
        assertEquals("newer synthetic value", clipboard.getPrimaryClip().getItemAt(0).getText().toString());
        clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
      });
    }
  }
}
