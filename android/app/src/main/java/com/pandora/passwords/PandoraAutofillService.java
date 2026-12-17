package com.pandora.passwords;

import android.app.PendingIntent;
import android.app.assist.AssistStructure;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.SystemClock;
import android.service.autofill.*;
import android.text.InputType;
import android.view.View;
import android.view.autofill.AutofillId;
import android.view.autofill.AutofillValue;
import android.widget.RemoteViews;
import androidx.annotation.NonNull;
import androidx.annotation.RequiresApi;
import java.util.*;

/**
 * Native login forms only. No browser guessing, collecting form text or automatic saving.
 * The first dataset contains no account names or values. Authentication is per request.
 */
@RequiresApi(26)
public final class PandoraAutofillService extends AutofillService {
  static final long TTL = 90_000L;
  private static final Map<String, Request> requests = new LinkedHashMap<>();

  static final class Request {
    final AutofillTarget target;
    final AutofillId login;
    final AutofillId password;
    final long expires = SystemClock.elapsedRealtime() + TTL;
    Request(AutofillTarget target, AutofillId login, AutofillId password) {
      this.target = target;
      this.login = login;
      this.password = password;
    }

    boolean valid(Context context) {
      try {
        return SystemClock.elapsedRealtime() < expires
          && target.matches(AutofillTarget.resolve(context, target.packageName));
      } catch (Exception ignored) { return false; }
    }

    boolean same(Request other) {
      return other != null && target.matches(other.target)
        && password.equals(other.password) && Objects.equals(login, other.login);
    }

    @SuppressWarnings("deprecation") // Common dataset contract across Android 8–15.
    Dataset dataset(Context context, String username, String secret, PendingIntent auth) {
      RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.autofill_suggestion);
      Dataset.Builder builder = new Dataset.Builder(row);
      if (login != null && (auth != null || (username != null && !username.isEmpty())))
        builder.setValue(login, auth != null ? null : AutofillValue.forText(username));
      builder.setValue(password, auth != null ? null : AutofillValue.forText(secret));
      if (auth != null) builder.setAuthentication(auth.getIntentSender());
      return builder.build();
    }
  }

  static synchronized Request take(String token) {
    return token == null ? null : requests.remove(token);
  }

  private static synchronized String keep(Request request) {
    long now = SystemClock.elapsedRealtime();
    requests.values().removeIf(value -> value.expires <= now);
    while (requests.size() >= 8) requests.remove(requests.keySet().iterator().next());
    String action = "com.pandora.passwords.FILL." + UUID.randomUUID();
    requests.put(action, request);
    return action;
  }

  static Request inspect(Context context, AssistStructure structure) throws Exception {
    if (structure == null || structure.getActivityComponent() == null
        || structure.getWindowNodeCount() != 1) return null;
    String owner = structure.getActivityComponent().getPackageName();
    AutofillId login = null, password = null;
    boolean focused = false;
    ArrayDeque<AssistStructure.ViewNode> pending = new ArrayDeque<>();
    pending.add(structure.getWindowNodeAt(0).getRootViewNode());
    int count = 0;
    while (!pending.isEmpty()) {
      if (++count > 1500) return null;
      AssistStructure.ViewNode node = pending.removeFirst();
      if (node.getVisibility() != View.VISIBLE) continue;
      String typeName = node.getClassName();
      if (node.getWebDomain() != null || node.getHtmlInfo() != null
          || (typeName != null && typeName.toLowerCase(Locale.ROOT).contains("webview"))) return null;
      if (node.getChildCount() > 1500 - count - pending.size()) return null;
      for (int i = 0; i < node.getChildCount(); i++) pending.add(node.getChildAt(i));
      if (node.getAutofillType() != View.AUTOFILL_TYPE_TEXT || !node.isEnabled() || node.getAutofillId() == null)
        continue;
      int input = node.getInputType(), variation = input & InputType.TYPE_MASK_VARIATION;
      boolean text = (input & InputType.TYPE_MASK_CLASS) == InputType.TYPE_CLASS_TEXT;
      boolean web = text && (variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
        || variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS);
      boolean passwordType = text && (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
        || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
      boolean email = text && variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS;
      CredentialFields.Kind kind = CredentialFields.classify(node.getAutofillHints(), passwordType, email, web);
      if (kind == CredentialFields.Kind.REJECT) return null;
      if (kind == CredentialFields.Kind.SKIP) continue;
      if (node.isFocused()) focused = true;
      if (kind == CredentialFields.Kind.PASSWORD) {
        if (password != null) return null;
        password = node.getAutofillId();
      } else {
        if (login != null) return null;
        login = node.getAutofillId();
      }
    }
    if (!focused || password == null || password.equals(login)) return null;
    return new Request(AutofillTarget.resolve(context, owner), login, password);
  }

  @Override public void onFillRequest(@NonNull FillRequest input, @NonNull CancellationSignal cancel,
                                       @NonNull FillCallback callback) {
    FillResponse response = null;
    String token = null;
    try {
      List<FillContext> contexts = input.getFillContexts();
      if (!cancel.isCanceled() && !contexts.isEmpty()) {
        Request request = inspect(this, contexts.get(contexts.size() - 1).getStructure());
        if (request != null) {
          token = keep(request);
          Intent intent = new Intent(this, AutofillAuthActivity.class)
            .setAction(token).setPackage(getPackageName());
          // Android adds EXTRA_ASSIST_STRUCTURE to the explicit one-shot intent. A mutable
          // pending intent is required; its target and action are fixed and re-verified.
          int flags = PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_CANCEL_CURRENT;
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
          PendingIntent auth = PendingIntent.getActivity(this, 0, intent, flags);
          response = new FillResponse.Builder().addDataset(request.dataset(this, null, null, auth)).build();
        }
      }
    } catch (Exception ignored) { take(token); }
    if (cancel.isCanceled()) { take(token); return; }
    callback.onSuccess(response);
  }

  @Override public void onSaveRequest(@NonNull SaveRequest request, @NonNull SaveCallback callback) {
    callback.onSuccess(); // no SaveInfo is advertised
  }
}
