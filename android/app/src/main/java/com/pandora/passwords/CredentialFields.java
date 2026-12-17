package com.pandora.passwords;

import java.util.Locale;

/** Pure metadata classification. No labels, existing values, or text are inspected. */
final class CredentialFields {
  enum Kind { SKIP, REJECT, USERNAME, PASSWORD }

  static Kind classify(String[] hints, boolean passwordType, boolean emailType, boolean web) {
    if (web) return Kind.REJECT;
    boolean username = emailType;
    boolean password = passwordType;
    if (hints != null) for (String hint : hints) {
      if (hint == null) continue;
      String h = hint.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
      if (h.startsWith("new") || h.startsWith("creditcard") || h.contains("onetime")
        || h.contains("otp") || h.contains("verificationcode") || h.contains("confirm")
        || h.contains("securitycode") || h.equals("pin")) return Kind.REJECT;
      if (h.equals("username") || h.equals("emailaddress") || h.equals("email")) username = true;
      if (h.equals("password") || h.equals("currentpassword")) password = true;
    }
    if (username && password) return Kind.REJECT;
    if (username) return Kind.USERNAME;
    if (password) return Kind.PASSWORD;
    return Kind.SKIP;
  }
}
