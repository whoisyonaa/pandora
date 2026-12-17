package com.pandora.passwords;

import android.app.assist.AssistStructure;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.WindowManager;
import android.view.autofill.AutofillManager;
import android.webkit.WebView;
import androidx.annotation.RequiresApi;
import androidx.core.os.BundleCompat;
import com.getcapacitor.BridgeActivity;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;

/** Short-lived, read-only bridge: no main vault session, sync, clipboard or quick-unlock plugin. */
@RequiresApi(26)
public final class AutofillAuthActivity extends BridgeActivity {
  private final Handler main = new Handler(Looper.getMainLooper());
  private final AtomicBoolean finished = new AtomicBoolean();
  private final Runnable timeout = this::cancel;
  private volatile PandoraAutofillService.Request request;
  private volatile byte[] openedSnapshot;

  @Override public void onCreate(Bundle savedState) {
    setResult(RESULT_CANCELED, new Intent());
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    if (Build.VERSION.SDK_INT >= 31) getWindow().setHideOverlayWindows(true);
    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
    try {
      Intent intent = getIntent();
      PandoraAutofillService.Request pending = PandoraAutofillService.take(intent.getAction());
      Bundle extras = intent.getExtras();
      if (savedState == null && pending != null && pending.valid(this) && extras != null) {
        AssistStructure structure = BundleCompat.getParcelable(extras, AutofillManager.EXTRA_ASSIST_STRUCTURE, AssistStructure.class);
        if (pending.same(PandoraAutofillService.inspect(this, structure))) request = pending;
      }
    } catch (Exception ignored) { request = null; }
    // Do not forward the other app's structure to Capacitor plugins or retain it in the WebView.
    setIntent(new Intent(this, AutofillAuthActivity.class));
    registerPlugin(PandoraAutofillPlugin.class);
    super.onCreate(null);
    if (request == null || getBridge() == null) { cancel(); return; }
    WebView webView = getBridge().getWebView();
    MainActivity.systemFrame(this, webView);
    MainActivity.secureWebView(webView);
    webView.setSaveEnabled(false);
    webView.setSaveFromParentEnabled(false);
    main.postDelayed(timeout, Math.max(1, request.expires - SystemClock.elapsedRealtime()));
  }

  AutofillTarget target() throws Exception {
    PandoraAutofillService.Request pending = request;
    if (finished.get() || pending == null || !pending.valid(this)) throw new IllegalStateException();
    return pending.target;
  }

  private static byte[] digest(String text) throws Exception {
    return MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
  }

  String readSnapshot() throws Exception {
    target();
    String text = PandoraFilesPlugin.forContext(this).read();
    if (text == null) throw new IllegalStateException();
    openedSnapshot = digest(text);
    return text;
  }

  void complete(String username, String secret) throws Exception {
    target();
    if (secret == null || secret.isEmpty() || secret.length() > 100_000 || username == null || username.length() > 100_000)
      throw new IllegalArgumentException();
    byte[] opened = openedSnapshot;
    String current = PandoraFilesPlugin.forContext(this).read();
    if (opened == null || current == null || !MessageDigest.isEqual(opened, digest(current)))
      throw new IllegalStateException();
    runOnUiThread(() -> {
      PandoraAutofillService.Request active = request;
      if (active == null || !active.valid(this) || !hasWindowFocus()) { cancel(); return; }
      if (!finished.compareAndSet(false, true)) return;
      try {
        Intent result = new Intent();
        result.putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, active.dataset(this, username, secret, null));
        setResult(RESULT_OK, result);
      } finally {
        finish();
      }
    });
  }

  void cancel() {
    if (!finished.compareAndSet(false, true)) return;
    setResult(RESULT_CANCELED, new Intent());
    finish();
  }

  @Override public void onStop() {
    cancel();
    super.onStop();
  }

  @Override public void onDestroy() {
    main.removeCallbacks(timeout);
    request = null;
    openedSnapshot = null;
    super.onDestroy();
  }
}
