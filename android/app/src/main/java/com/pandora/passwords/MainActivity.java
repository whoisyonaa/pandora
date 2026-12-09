package com.pandora.passwords;

import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(PandoraNativePlugin.class);
    super.onCreate(savedInstanceState);

    // Secure by default: no screenshots or recents preview until the user turns it off in settings.
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);

    WebView webView = getBridge().getWebView();
    WebSettings s = webView.getSettings();
    s.setTextZoom(100);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setGeolocationEnabled(false);
    s.setSaveFormData(false);
    s.setSupportMultipleWindows(false);
    s.setMediaPlaybackRequiresUserGesture(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) s.setSafeBrowsingEnabled(true);
    webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) webView.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);

    boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    WebView.setWebContentsDebuggingEnabled(debuggable);
  }
}
