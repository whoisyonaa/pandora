package com.pandora.passwords;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(PandoraNativePlugin.class);
    registerPlugin(PandoraFilesPlugin.class);
    registerPlugin(PandoraExportPlugin.class);
    registerPlugin(PandoraNetworkPlugin.class);
    if (Build.VERSION.SDK_INT >= 26) registerPlugin(PandoraAutofillPlugin.class);
    super.onCreate(savedInstanceState);

    // Secure by default: no screenshots or recents preview until the user turns it off in settings.
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);

    if (getBridge() != null) {
      WebView view = getBridge().getWebView();
      systemFrame(this, view);
      secureWebView(view);
    }
  }

  // Android 15 draws the bars over the area left by Capacitor's inset margins.
  // Paint that parent, not the page; preserve the framework's cutout and IME handling.
  static void systemFrame(Activity activity, WebView view) {
    Window window = activity.getWindow();
    window.setBackgroundDrawableResource(R.color.pandora_frame);
    boolean deviceLight = lightNavigation(activity);
    if (view.getParent() instanceof View) {
      View surface = (View) view.getParent();
      if (deviceLight) surface.setBackground(new NavigationFrame(surface));
      else surface.setBackgroundResource(R.color.pandora_frame);
    }
    WindowInsetsControllerCompat insets = WindowCompat.getInsetsController(window, window.getDecorView());
    insets.setAppearanceLightStatusBars(false);
    insets.setAppearanceLightNavigationBars(deviceLight);
  }

  static boolean lightNavigation(Activity activity) {
    return Build.VERSION.SDK_INT >= 35 &&
        (activity.getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
          != android.content.res.Configuration.UI_MODE_NIGHT_YES;
  }

  // Keep only the external navigation strip in the device theme. Android 15
  // paints its controls over the app; Capacitor already excludes these margins
  // from WebView content. Nothing consumes touch events or keyboard insets.
  private static final class NavigationFrame extends android.graphics.drawable.ColorDrawable {
    private final View host;
    private final android.graphics.Paint bar = new android.graphics.Paint();

    NavigationFrame(View parent) {
      super(parent.getContext().getColor(R.color.pandora_frame));
      host = parent;
      bar.setColor(0xffececee);
    }

    @Override public void draw(android.graphics.Canvas canvas) {
      super.draw(canvas);
      androidx.core.view.WindowInsetsCompat window = androidx.core.view.ViewCompat.getRootWindowInsets(host);
      if (window == null) return;
      androidx.core.graphics.Insets margin = window.getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars());
      int w = getBounds().width(), h = getBounds().height();
      if (margin.bottom > 0) canvas.drawRect(0, h - margin.bottom, w, h, bar);
      if (margin.left > 0) canvas.drawRect(0, 0, margin.left, h, bar);
      if (margin.right > 0) canvas.drawRect(w - margin.right, 0, w, h, bar);
    }
  }

  @SuppressWarnings("deprecation")
  static void secureWebView(WebView webView) {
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

    WebView.setWebContentsDebuggingEnabled(false);
  }
}
