package com.pandora.passwords;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.WindowManager;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Pandora 1.1 native layer.
 *
 * Quick unlock stores the random 256-bit VAULT KEY, never the master password.
 *  - PIN: key = HMAC-SHA256(Keystore HMAC key, salt || pin). The HMAC key never leaves the Keystore (TEE/StrongBox
 *    when present), so a copied prefs file cannot be brute-forced off the device. The failure counter is written
 *    BEFORE each check; after 5 failures the PIN blob is erased.
 *  - Biometrics: an auth-bound Keystore AES key (BIOMETRIC_STRONG, invalidated by new enrollments) that can only be
 *    used through BiometricPrompt with a CryptoObject. The UI gate alone is never trusted.
 */
@CapacitorPlugin(name = "PandoraNative")
public class PandoraNativePlugin extends Plugin {
  private static final String PREFS = "pandora_unlock_v2";
  private static final String ALIAS_PIN_MAC = "pandora_unlock_pinmac_v2";
  private static final String ALIAS_BIO = "pandora_unlock_bio_v2";
  private static final int MAX_ATTEMPTS = 5;
  private static final String KEYSTORE = "AndroidKeyStore";

  // Pandora 0.x stored the master password itself here (protected by Keystore). Wiped after migration.
  private static final String LEGACY_PREFS = "pandora_device_auth";
  private static final String LEGACY_ALIAS = "pandora_master_password_v1";

  private final SecureRandom random = new SecureRandom();
  private final Handler main = new Handler(Looper.getMainLooper());
  private static final Object PIN_LOCK = new Object();

  /* ------------------------------------------------------------------ helpers */

  private SharedPreferences prefs() {
    return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
  }

  private static String b64(byte[] v) {
    return Base64.encodeToString(v, Base64.NO_WRAP);
  }

  private static byte[] unb64(String v) {
    return Base64.decode(v, Base64.NO_WRAP);
  }

  private static boolean validPin(String pin) {
    return pin != null && pin.matches("[0-9]{4,12}");
  }

  private static byte[] aad(String keyId) {
    return ("pandora/quick-unlock/" + keyId).getBytes(StandardCharsets.UTF_8);
  }

  private KeyStore keyStore() throws Exception {
    KeyStore ks = KeyStore.getInstance(KEYSTORE);
    ks.load(null);
    return ks;
  }

  private SecretKey pinMacKey(boolean create) throws Exception {
    KeyStore ks = keyStore();
    SecretKey existing = (SecretKey) ks.getKey(ALIAS_PIN_MAC, null);
    if (existing != null || !create) return existing;
    KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, KEYSTORE);
    gen.init(new KeyGenParameterSpec.Builder(ALIAS_PIN_MAC, KeyProperties.PURPOSE_SIGN).build());
    return gen.generateKey();
  }

  private byte[] pinKey(String pin, byte[] salt, boolean enroll) throws Exception {
    Mac mac = Mac.getInstance("HmacSHA256");
    SecretKey key = pinMacKey(enroll);
    if (key == null || salt.length != 16) throw new IllegalStateException();
    mac.init(key);
    mac.update(salt);
    byte[] digits = pin.getBytes(StandardCharsets.US_ASCII);
    try { return mac.doFinal(digits); } finally { Arrays.fill(digits, (byte) 0); }
  }

  private String counterTag(String keyId, byte[] salt, int failures) throws Exception {
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(pinMacKey(false));
    mac.update(("pandora/pin-count/" + keyId + "/").getBytes(StandardCharsets.UTF_8));
    mac.update(salt);
    mac.update((byte) failures);
    return b64(mac.doFinal());
  }

  private SharedPreferences.Editor count(SharedPreferences.Editor edit, String keyId, byte[] salt, int failures) throws Exception {
    return edit.putInt("pin_failures", failures).putInt("pin_revision", 3)
      .putString("pin_counter_tag", counterTag(keyId, salt, failures));
  }

  private static byte[] seal(byte[] key, byte[] iv, byte[] plain, byte[] aad) throws Exception {
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
    c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
    c.updateAAD(aad);
    return c.doFinal(plain);
  }

  private static byte[] open(byte[] key, byte[] iv, byte[] data, byte[] aad) throws Exception {
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
    c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
    c.updateAAD(aad);
    return c.doFinal(data);
  }

  private boolean biometricAvailable() {
    return BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
      == BiometricManager.BIOMETRIC_SUCCESS;
  }

  private void deleteAlias(String alias) {
    try {
      keyStore().deleteEntry(alias);
    } catch (Exception ignored) {
      // Already gone.
    }
  }

  // Quick-unlock revocation is a durability boundary. Do not report success
  // until SharedPreferences confirms persistence and the alias is discarded.
  private boolean wipePin() {
    synchronized (PIN_LOCK) {
      deleteAlias(ALIAS_PIN_MAC);
      return prefs().edit().remove("pin_salt").remove("pin_iv").remove("pin_blob")
        .remove("pin_failures").remove("pin_revision").remove("pin_counter_tag").commit();
    }
  }

  private boolean wipeBiometric() {
    deleteAlias(ALIAS_BIO);
    return prefs().edit().remove("bio_iv").remove("bio_blob").commit();
  }

  private boolean wipeLegacyAuth() {
    SharedPreferences legacy = getContext().getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE);
    boolean cleared = legacy.edit().clear().commit();
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) getContext().deleteSharedPreferences(LEGACY_PREFS);
    deleteAlias(LEGACY_ALIAS);
    return cleared;
  }

  private JSObject statusObject() {
    SharedPreferences p = prefs();
    int failures = p.getInt("pin_failures", 0);
    boolean pin = p.contains("pin_blob") && failures >= 0 && failures < MAX_ATTEMPTS;
    boolean bio = p.contains("bio_blob");
    JSObject o = new JSObject();
    o.put("pin", pin);
    o.put("biometric", bio);
    o.put("biometricAvailable", biometricAvailable());
    o.put("attemptsLeft", pin ? MAX_ATTEMPTS - failures : 0);
    o.put("keyId", (pin || bio) ? p.getString("key_id", null) : null);
    return o;
  }

  /* ------------------------------------------------------------------ status / PIN */

  @PluginMethod
  public void status(PluginCall call) {
    synchronized (PIN_LOCK) { call.resolve(statusObject()); }
  }

  @PluginMethod
  public void enrollPin(PluginCall call) {
    synchronized (PIN_LOCK) { enrollLocked(call); }
  }

  private void enrollLocked(PluginCall call) {
    String key = call.getString("key");
    String keyId = call.getString("keyId");
    String pin = call.getString("pin");
    if (key == null || keyId == null) {
      call.reject("Нет ключа хранилища");
      return;
    }
    if (!validPin(pin)) {
      call.reject("PIN должен состоять из 4–12 цифр");
      return;
    }
    byte[] raw = null;
    byte[] k = null;
    try {
      raw = unb64(key);
      if (raw.length != 32) throw new IllegalArgumentException("bad key");
      byte[] salt = new byte[16];
      byte[] iv = new byte[12];
      random.nextBytes(salt);
      random.nextBytes(iv);
      k = pinKey(pin, salt, true);
      byte[] blob = seal(k, iv, raw, aad(keyId));
      String oldKeyId = prefs().getString("key_id", null);
      SharedPreferences.Editor e = prefs().edit()
        .putString("pin_salt", b64(salt))
        .putString("pin_iv", b64(iv))
        .putString("pin_blob", b64(blob))
        .putInt("pin_failures", 0)
        .putString("key_id", keyId);
      if (oldKeyId != null && !oldKeyId.equals(keyId)) e.remove("bio_iv").remove("bio_blob");
      if (!count(e, keyId, salt, 0).commit()) { wipePin(); throw new IllegalStateException(); }
      call.resolve();
    } catch (Exception ex) {
      call.reject("Не удалось сохранить PIN");
    } finally {
      if (raw != null) Arrays.fill(raw, (byte) 0);
      if (k != null) Arrays.fill(k, (byte) 0);
    }
  }

  @PluginMethod
  public void unlockPin(PluginCall call) {
    synchronized (PIN_LOCK) { unlockLocked(call); }
  }

  private void unlockLocked(PluginCall call) {
    SharedPreferences p = prefs();
    String pin = call.getString("pin");
    if (!p.contains("pin_blob")) { call.reject("Вход по PIN не настроен"); return; }
    int failures = p.getInt("pin_failures", 0);
    JSObject result = new JSObject();
    if (failures < 0 || failures >= MAX_ATTEMPTS) {
      wipePin();
      result.put("attemptsLeft", 0);
      call.resolve(result);
      return;
    }
    if (!validPin(pin)) {
      result.put("attemptsLeft", MAX_ATTEMPTS - failures);
      call.resolve(result);
      return;
    }
    String keyId = p.getString("key_id", "");
    byte[] k = null, raw = null;
    try {
      byte[] salt = unb64(p.getString("pin_salt", ""));
      int revision = p.getInt("pin_revision", 2);
      if (revision != 2 && revision != 3) throw new IllegalStateException();
      if (revision == 3 && !MessageDigest.isEqual(unb64(p.getString("pin_counter_tag", "")),
          unb64(counterTag(keyId, salt, failures)))) throw new IllegalStateException();
      // Migrate the signed attempt counter without replacing the 1.0 sealed key.
      // Debit and confirm persistence BEFORE evaluating the PIN; process death consumes a try.
      if (!count(p.edit(), keyId, salt, failures + 1).commit()) throw new IllegalStateException();
      k = pinKey(pin, salt, false);
      raw = open(k, unb64(p.getString("pin_iv", "")), unb64(p.getString("pin_blob", "")), aad(keyId));
      if (raw.length != 32 || !count(p.edit(), keyId, salt, 0).commit()) throw new IllegalStateException();
      result.put("key", b64(raw));
      result.put("keyId", keyId);
      result.put("attemptsLeft", MAX_ATTEMPTS);
      call.resolve(result);
    } catch (javax.crypto.AEADBadTagException bad) {
      int left = MAX_ATTEMPTS - failures - 1;
      if (left == 0) wipePin();
      result.put("attemptsLeft", left);
      call.resolve(result);
    } catch (Exception ex) {
      wipePin();
      call.reject("Вход по PIN недоступен. Войдите по мастер-паролю");
    } finally {
      if (k != null) Arrays.fill(k, (byte) 0);
      if (raw != null) Arrays.fill(raw, (byte) 0);
    }
  }

  /* ------------------------------------------------------------------ biometrics */

  private SecretKey createBioKey() throws Exception {
    deleteAlias(ALIAS_BIO);
    KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(
      ALIAS_BIO,
      KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setUserAuthenticationRequired(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) b.setInvalidatedByBiometricEnrollment(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
    } else {
      requireLegacyBiometricPerUse(b);
    }
    KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
    gen.init(b.build());
    return gen.generateKey();
  }

  // API 23–29 only: the per-operation setter was replaced at API 30.
  @SuppressWarnings("deprecation")
  private static void requireLegacyBiometricPerUse(KeyGenParameterSpec.Builder builder) {
    builder.setUserAuthenticationValidityDurationSeconds(-1);
  }

  private interface CipherDone {
    void run(Cipher cipher) throws Exception;
  }

  private void authenticate(PluginCall call, Cipher cipher, String title, String subtitle, String cancel, CipherDone done) {
    Activity activity = getActivity();
    if (!(activity instanceof FragmentActivity)) {
      call.reject("Биометрия недоступна");
      return;
    }
    activity.runOnUiThread(() -> {
      BiometricPrompt prompt = new BiometricPrompt(
        (FragmentActivity) activity,
        ContextCompat.getMainExecutor(activity),
        new BiometricPrompt.AuthenticationCallback() {
          @Override
          public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
            BiometricPrompt.CryptoObject co = result.getCryptoObject();
            if (co == null || co.getCipher() == null) {
              call.reject("Биометрия не подтвердила ключ");
              return;
            }
            try {
              done.run(co.getCipher());
            } catch (Exception ex) {
              call.reject("Не удалось расшифровать ключ. Войдите по мастер-паролю");
            }
          }

          @Override
          public void onAuthenticationError(int code, @NonNull CharSequence message) {
            boolean cancelled = code == BiometricPrompt.ERROR_USER_CANCELED
              || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON
              || code == BiometricPrompt.ERROR_CANCELED;
            call.reject(cancelled ? "Отменено" : message.toString(), cancelled ? "cancelled" : "biometric_error");
          }
        }
      );
      BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
        .setTitle(title)
        .setSubtitle(subtitle)
        .setNegativeButtonText(cancel)
        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        .setConfirmationRequired(false)
        .build();
      prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
    });
  }

  @PluginMethod
  public void enrollBiometric(PluginCall call) {
    String key = call.getString("key");
    String keyId = call.getString("keyId");
    if (key == null || keyId == null) {
      call.reject("Нет ключа хранилища");
      return;
    }
    if (!biometricAvailable()) {
      call.reject("На устройстве нет надёжной биометрии (класс 3)");
      return;
    }
    try {
      SecretKey bioKey = createBioKey();
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, bioKey);
      authenticate(call, cipher, "Включить вход по отпечатку", "Подтвердите, что это вы", "Отмена", (c) -> {
        byte[] raw = unb64(key);
        try {
          c.updateAAD(aad(keyId));
          byte[] blob = c.doFinal(raw);
          synchronized (PIN_LOCK) {
            if (raw.length != 32) throw new IllegalStateException();
            if (!keyId.equals(prefs().getString("key_id", keyId))) wipePin();
            if (!prefs().edit().putString("bio_iv", b64(c.getIV())).putString("bio_blob", b64(blob))
                .putString("key_id", keyId).commit()) { wipeBiometric(); throw new IllegalStateException(); }
          }
          call.resolve();
        } finally {
          Arrays.fill(raw, (byte) 0);
        }
      });
    } catch (Exception ex) {
      call.reject("Не удалось включить биометрию");
    }
  }

  @PluginMethod
  public void unlockBiometric(PluginCall call) {
    SharedPreferences p = prefs();
    if (!p.contains("bio_blob")) {
      call.reject("Вход по отпечатку не настроен");
      return;
    }
    String keyId = p.getString("key_id", "");
    try {
      SecretKey bioKey = (SecretKey) keyStore().getKey(ALIAS_BIO, null);
      if (bioKey == null) throw new KeyPermanentlyInvalidatedException();
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, bioKey, new GCMParameterSpec(128, unb64(p.getString("bio_iv", ""))));
      authenticate(
        call,
        cipher,
        call.getString("title", "Вход в Pandora"),
        "Приложите палец",
        call.getString("cancel", "Отмена"),
        (c) -> {
          c.updateAAD(aad(keyId));
          byte[] raw = c.doFinal(unb64(p.getString("bio_blob", "")));
          JSObject res = new JSObject();
          res.put("key", b64(raw));
          res.put("keyId", keyId);
          Arrays.fill(raw, (byte) 0);
          call.resolve(res);
        }
      );
    } catch (KeyPermanentlyInvalidatedException ex) {
      wipeBiometric();
      call.reject("Отпечатки на устройстве изменились. Войдите по паролю и включите вход по отпечатку заново", "invalidated");
    } catch (Exception ex) {
      call.reject("Биометрия недоступна");
    }
  }

  @PluginMethod
  public void disableBiometric(PluginCall call) {
    if (wipeBiometric()) call.resolve();
    else call.reject("Не удалось подтвердить отключение биометрии");
  }

  @PluginMethod
  public void clearUnlock(PluginCall call) {
    synchronized (PIN_LOCK) {
      // Always attempt every revocation, even if an earlier operation failed.
      boolean pin = wipePin();
      boolean bio = wipeBiometric();
      boolean id = prefs().edit().remove("key_id").commit();
      boolean legacy = wipeLegacyAuth();
      if (pin && bio && id && legacy) call.resolve();
      else call.reject("Не удалось подтвердить отключение быстрого входа");
    }
  }

  @PluginMethod
  public void clearLegacyAuth(PluginCall call) {
    if (wipeLegacyAuth()) call.resolve();
    else call.reject("Не удалось подтвердить удаление прежнего быстрого входа");
  }

  /* ------------------------------------------------------------------ screen, clipboard, version */

  @PluginMethod
  public void setSecureScreen(PluginCall call) {
    boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
    Activity activity = getActivity();
    activity.runOnUiThread(() -> {
      if (enabled) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
      else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
      if (Build.VERSION.SDK_INT >= 33) activity.setRecentsScreenshotEnabled(!enabled);
      call.resolve();
    });
  }

  @PluginMethod
  public void copySecret(PluginCall call) {
    String text = call.getString("text", "");
    int clearAfter = call.getInt("clearAfterMs", 30000);
    main.post(() -> {
      try {
        if (!(getActivity() instanceof MainActivity)) throw new IllegalStateException();
        OwnedClipboard.copy(getContext(), text, clearAfter);
        call.resolve();
      } catch (Exception e) { call.reject("Не удалось скопировать"); }
    });
  }

  @Override protected void handleOnResume() { OwnedClipboard.onResume(); }

  @PluginMethod
  public void openProjectLink(PluginCall call) {
    String url = call.getString("url");
    if (!ProviderPolicy.isProjectLink(url)) { call.reject("Адрес не поддерживается"); return; }
    main.post(() -> {
      try {
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        open.addCategory(Intent.CATEGORY_BROWSABLE);
        getActivity().startActivity(open);
        call.resolve();
      } catch (RuntimeException ignored) { call.reject("Не удалось открыть браузер"); }
    });
  }

  @PluginMethod
  public void appVersion(PluginCall call) {
    JSObject o = new JSObject();
    try {
      PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
      o.put("version", info.versionName);
    } catch (Exception ex) {
      o.put("version", BuildConfig.VERSION_NAME);
    }
    call.resolve(o);
  }
}
