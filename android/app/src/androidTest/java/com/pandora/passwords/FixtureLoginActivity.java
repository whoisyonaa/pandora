package com.pandora.passwords;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.view.WindowManager;
import android.view.autofill.AutofillManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.test.filters.SdkSuppress;

/**
 * Native receiver packaged solely in the instrumentation APK (a distinct app).
 * Never logs, saves, or sends fields. Reports only an exact match of both fixture
 * values and the unchanged fixture clipboard marker. No real credentials.
 */
@SdkSuppress(minSdkVersion = 26)
public final class FixtureLoginActivity extends Activity {
  private static final String MARKER = "pandora-fixture-clipboard";
  private EditText account, secret;
  private TextView result;
  private ClipboardManager clipboard;
  private boolean asked;

  @Override public void onCreate(Bundle saved) {
    super.onCreate(saved);
    if (Build.VERSION.SDK_INT < 26 || saved != null ||
        !"com.pandora.passwords.preview.test".equals(getPackageName()) ||
        !"com.pandora.passwords.QA_LOGIN".equals(getIntent().getAction()) ||
        !(Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish"))) {
      finish();
      return;
    }
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
    clipboard = getSystemService(ClipboardManager.class);
    LinearLayout form = new LinearLayout(this);
    form.setOrientation(LinearLayout.VERTICAL);
    form.setPadding(48, 180, 48, 48);
    result = new TextView(this);
    result.setText("Pandora fixture: ready");
    form.addView(result);
    account = field("Fixture account", View.AUTOFILL_HINT_USERNAME, InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
    secret = field("Fixture secret", View.AUTOFILL_HINT_PASSWORD, InputType.TYPE_TEXT_VARIATION_PASSWORD);
    form.addView(account);
    form.addView(secret);
    setContentView(form);
  }

  private EditText field(String label, String hint, int variation) {
    EditText view = new EditText(this);
    view.setId(View.generateViewId());
    view.setSaveEnabled(false);
    view.setShowSoftInputOnFocus(false);
    view.setInputType(InputType.TYPE_CLASS_TEXT | variation);
    view.setHint(label);
    view.setAutofillHints(hint);
    view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
    return view;
  }

  @Override public void onWindowFocusChanged(boolean focus) {
    super.onWindowFocusChanged(focus);
    if (!focus || account == null || asked) return;
    asked = true;
    clipboard.setPrimaryClip(ClipData.newPlainText("QA", MARKER));
    account.requestFocus();
    // Explicit framework request. The system, not this fixture, binds the service.
    account.postDelayed(() -> {
      if (!isFinishing() && hasWindowFocus() && account.length() == 0)
        getSystemService(AutofillManager.class).requestAutofill(account);
    }, 450);
    result.postDelayed(this::check, 300);
  }

  private void check() {
    if (isFinishing() || isDestroyed()) return;
    if (hasWindowFocus() && "demo@example.test".contentEquals(account.getText()) &&
        "  Synthetic-Only • Windows and Android  ".contentEquals(secret.getText())) {
      ClipData clip = clipboard.getPrimaryClip();
      if (clip != null && clip.getItemCount() == 1 && MARKER.contentEquals(clip.getItemAt(0).getText())) {
        result.setText("Pandora fixture: exact pair and clipboard verified");
      } else result.setText("Pandora fixture: marker missing");
      return;
    }
    result.postDelayed(this::check, 200);
  }
}
