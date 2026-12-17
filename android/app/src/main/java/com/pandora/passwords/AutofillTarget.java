package com.pandora.passwords;

import android.content.Context;
import android.content.Intent;
import android.content.pm.*;
import android.os.Build;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import java.security.MessageDigest;
import java.util.*;

/** A label is for display only. Identity = exact package + sorted current signing certificates. */
@RequiresApi(26)
final class AutofillTarget {
  final String packageName;
  final String signer;
  final String label;

  private AutofillTarget(String name, String signer, String label) {
    this.packageName = name;
    this.signer = signer;
    this.label = label;
  }

  static Intent launcher() {
    return new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
  }

  private static String hex(byte[] value) {
    StringBuilder out = new StringBuilder(value.length * 2);
    for (byte v : value) out.append(String.format(Locale.ROOT, "%02x", v & 255));
    return out.toString();
  }

  @SuppressWarnings("deprecation")
  static AutofillTarget resolve(Context context, String name) throws Exception {
    if (name == null || name.equals(context.getPackageName()) || name.length() > 255
        || !name.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+"))
      throw new IllegalArgumentException();
    PackageManager pm = context.getPackageManager();
    if (pm.resolveActivity(launcher().setPackage(name), 0) == null) throw new IllegalArgumentException();
    PackageInfo info = pm.getPackageInfo(name, Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
      ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES);
    if (!name.equals(info.packageName) || info.applicationInfo == null || !info.applicationInfo.enabled)
      throw new IllegalArgumentException();
    Signature[] certificates = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
      ? info.signingInfo.getApkContentsSigners() : info.signatures;
    if (certificates == null || certificates.length == 0 || certificates.length > 8) throw new IllegalArgumentException();
    ArrayList<String> signers = new ArrayList<>();
    for (Signature certificate : certificates)
      signers.add(hex(MessageDigest.getInstance("SHA-256").digest(certificate.toByteArray())));
    Collections.sort(signers);
    String label = display(pm.getApplicationLabel(info.applicationInfo));
    return new AutofillTarget(name, android.text.TextUtils.join(":", signers), label.isEmpty() ? name : label);
  }

  static String display(CharSequence value) {
    String text = String.valueOf(value).replaceAll("[\\p{Cc}\\p{Cf}]", " ").trim();
    return text.substring(0, Math.min(text.length(), 96));
  }

  JSObject describe() {
    JSObject out = new JSObject();
    out.put("packageName", packageName);
    out.put("signer", signer);
    out.put("label", label);
    return out;
  }

  boolean matches(AutofillTarget candidate) {
    return candidate != null && packageName.equals(candidate.packageName) && signer.equals(candidate.signer);
  }
}
