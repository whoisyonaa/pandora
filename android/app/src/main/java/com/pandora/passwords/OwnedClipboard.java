package com.pandora.passwords;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;

/** Main-thread only. No retained text and no "clear anyway" if Android hides the clipboard. */
final class OwnedClipboard {
  private static final String OWNER = "com.pandora.passwords.owner";
  private static final Handler MAIN = new Handler(Looper.getMainLooper());
  private static OwnedClipboard pending;

  private final ClipboardManager manager;
  private final String nonce;
  private final byte[] digest;
  private final long deadline;
  private final Runnable expire = this::check;

  private OwnedClipboard(ClipboardManager manager, String nonce, byte[] digest, int delay) {
    this.manager = manager;
    this.nonce = nonce;
    this.digest = digest;
    deadline = SystemClock.elapsedRealtime() + delay;
  }

  private static byte[] fingerprint(String nonce, String text) throws Exception {
    MessageDigest hash = MessageDigest.getInstance("SHA-256");
    hash.update(nonce.getBytes(StandardCharsets.UTF_8));
    return hash.digest(text.getBytes(StandardCharsets.UTF_8));
  }

  static void copy(Context context, String text, int clearAfter) throws Exception {
    ClipboardManager cm = (ClipboardManager) context.getApplicationContext().getSystemService(Context.CLIPBOARD_SERVICE);
    String nonce = UUID.randomUUID().toString();
    byte[] hash = fingerprint(nonce, text);
    // On 23 there are no ClipDescription extras; use a per-copy label.
    ClipData clip = ClipData.newPlainText(Build.VERSION.SDK_INT >= 24 ? "Pandora" : "Pandora " + nonce, text);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      PersistableBundle extras = new PersistableBundle();
      extras.putString(OWNER, nonce);
      extras.putBoolean(Build.VERSION.SDK_INT >= 33 ? ClipDescription.EXTRA_IS_SENSITIVE : "android.content.extra.IS_SENSITIVE", true);
      clip.getDescription().setExtras(extras);
    }
    cm.setPrimaryClip(clip);
    if (pending != null) MAIN.removeCallbacks(pending.expire);
    pending = null;
    if (clearAfter > 0) {
      int delay = Math.min(clearAfter, 600_000);
      pending = new OwnedClipboard(cm, nonce, hash, delay);
      MAIN.postDelayed(pending.expire, delay);
    }
  }

  static void onResume() {
    if (pending != null && SystemClock.elapsedRealtime() >= pending.deadline)
      MAIN.postDelayed(pending.expire, 200L);
  }

  private void check() {
    if (pending != this) return;
    long left = deadline - SystemClock.elapsedRealtime();
    if (left > 0) { MAIN.postDelayed(expire, left); return; }
    try {
      ClipDescription description = manager.getPrimaryClipDescription();
      if (description == null) return; // inaccessible, try once focus returns
      boolean owner;
      if (Build.VERSION.SDK_INT >= 24) {
        PersistableBundle extras = description.getExtras();
        owner = extras != null && nonce.equals(extras.getString(OWNER));
      } else {
        owner = ("Pandora " + nonce).equals(String.valueOf(description.getLabel()));
      }
      if (!owner) { pending = null; return; }
      ClipData clip = manager.getPrimaryClip();
      if (clip == null) return;
      pending = null;
      if (clip.getItemCount() != 1 || clip.getItemAt(0).getText() == null) return;
      if (!MessageDigest.isEqual(digest, fingerprint(nonce, clip.getItemAt(0).getText().toString()))) return;
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.clearPrimaryClip();
      else manager.setPrimaryClip(ClipData.newPlainText("", ""));
    } catch (Exception ignored) { /* no ownership proof: never erase another app's data */ }
  }
}
