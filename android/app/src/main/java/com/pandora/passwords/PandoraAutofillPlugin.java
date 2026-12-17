package com.pandora.passwords;

import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.Settings;
import android.view.autofill.AutofillManager;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.*;

@RequiresApi(26)
@CapacitorPlugin(name = "PandoraAutofill")
public final class PandoraAutofillPlugin extends Plugin {
  @PluginMethod public void launch(PluginCall call) {
    JSObject out = new JSObject();
    boolean auth = getActivity() instanceof AutofillAuthActivity;
    out.put("auth", auth);
    if (auth) {
      try { out.put("target", ((AutofillAuthActivity) getActivity()).target().describe()); }
      catch (Exception e) { call.reject("Запрос завершён"); return; }
    }
    call.resolve(out);
  }

  @PluginMethod public void status(PluginCall call) {
    if (!(getActivity() instanceof MainActivity)) { call.reject("Недоступно"); return; }
    AutofillManager manager = getContext().getSystemService(AutofillManager.class);
    JSObject out = new JSObject();
    out.put("supported", manager != null && manager.isAutofillSupported());
    out.put("enabled", manager != null && manager.hasEnabledAutofillServices());
    call.resolve(out);
  }

  @PluginMethod public void enable(PluginCall call) {
    if (!(getActivity() instanceof MainActivity)) { call.reject("Недоступно"); return; }
    getActivity().runOnUiThread(() -> {
      try {
        AutofillManager manager = getContext().getSystemService(AutofillManager.class);
        if (manager == null || !manager.isAutofillSupported()) throw new IllegalStateException();
        if (!manager.hasEnabledAutofillServices()) {
          Intent intent = new Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE);
          intent.setData(Uri.parse("package:" + getContext().getPackageName()));
          getActivity().startActivity(intent);
        }
        call.resolve();
      } catch (Exception e) { call.reject("Выберите Pandora в системных настройках автозаполнения"); }
    });
  }

  /** Native picker only on explicit request. Only the single chosen identity crosses the bridge. */
  @SuppressWarnings("deprecation")
  @PluginMethod public void selectTarget(PluginCall call) {
    if (!(getActivity() instanceof MainActivity)) { call.reject("Недоступно"); return; }
    try {
      Map<String, String> apps = new TreeMap<>();
      for (ResolveInfo item : getContext().getPackageManager().queryIntentActivities(AutofillTarget.launcher(), 0)) {
        if (item.activityInfo == null || !item.activityInfo.enabled || !item.activityInfo.exported) continue;
        String pkg = item.activityInfo.packageName;
        if (getContext().getPackageName().equals(pkg)) continue;
        String label = AutofillTarget.display(item.loadLabel(getContext().getPackageManager()));
        apps.put(pkg, label + "\n" + pkg);
      }
      if (apps.isEmpty()) throw new IllegalStateException();
      List<String> packages = new ArrayList<>(apps.keySet());
      Collections.sort(packages, (a, b) -> apps.get(a).compareToIgnoreCase(apps.get(b)));
      String[] rows = new String[packages.size()];
      for (int i = 0; i < rows.length; i++) rows[i] = apps.get(packages.get(i));
      getActivity().runOnUiThread(() -> {
        if (getActivity().isFinishing() || getActivity().isDestroyed()) { call.reject("Экран закрыт"); return; }
        AlertDialog picker = new AlertDialog.Builder(getActivity())
          .setTitle("Выберите приложение")
          .setItems(rows, (dialog, index) -> {
            try { call.resolve(AutofillTarget.resolve(getContext(), packages.get(index)).describe()); }
            catch (Exception changed) { call.reject("Подпись приложения недоступна"); }
          })
          .setNegativeButton("Отмена", (dialog, which) -> call.resolve(new JSObject()))
          .setOnCancelListener(dialog -> call.resolve(new JSObject())).create();
        if (picker.getWindow() != null) picker.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        picker.show();
      });
    } catch (Exception e) { call.reject("Не удалось открыть список приложений"); }
  }

  @PluginMethod public void readSnapshot(PluginCall call) {
    try {
      JSObject out = new JSObject();
      out.put("text", ((AutofillAuthActivity) getActivity()).readSnapshot());
      call.resolve(out);
    } catch (Exception e) { call.reject("Откройте хранилище в Pandora и повторите запрос"); }
  }

  @PluginMethod public void complete(PluginCall call) {
    try {
      ((AutofillAuthActivity) getActivity()).complete(call.getString("username", ""), call.getString("password"));
      call.resolve();
    } catch (Exception e) { call.reject("Запрос или хранилище изменились. Начните заново"); }
  }

  @PluginMethod public void cancel(PluginCall call) {
    if (getActivity() instanceof AutofillAuthActivity) getActivity().runOnUiThread(() -> ((AutofillAuthActivity) getActivity()).cancel());
    call.resolve();
  }
}
