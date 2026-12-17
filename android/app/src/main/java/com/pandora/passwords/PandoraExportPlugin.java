package com.pandora.passwords;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.SystemClock;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;
import org.json.JSONObject;

/**
 * SAF: only ACTION_CREATE_DOCUMENT, no general storage grant, no share-cache
 * copy, no persistent URI grant. The pending Android activity contains the
 * suggested name, never the CSV. A recreated process has no live destination.
 */
@CapacitorPlugin(name = "PandoraExport")
public final class PandoraExportPlugin extends Plugin {
  private boolean selecting;
  private Uri target;
  private String ticket;
  private long until;
  private boolean encrypted;

  @PluginMethod public synchronized void choose(PluginCall call) {
    String name = call.getString("name");
    if (!(getActivity() instanceof MainActivity) || name == null ||
        !name.matches("pandora(?:-backup)?-\\d{4}-\\d{2}-\\d{2}\\.(?:csv|pdv)") || selecting) {
      call.reject("Не удалось выбрать документ");
      return;
    }
    target = null;
    ticket = null;
    selecting = true;
    encrypted = name.endsWith(".pdv");
    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
    intent.addCategory(Intent.CATEGORY_OPENABLE);
    intent.setType(encrypted ? "application/octet-stream" : "text/csv");
    intent.putExtra(Intent.EXTRA_TITLE, name);
    getActivity().runOnUiThread(() -> {
      try { startActivityForResult(call, intent, "selected"); }
      catch (Exception e) {
        synchronized (PandoraExportPlugin.this) { selecting = false; }
        call.reject("Не удалось открыть системный выбор файла");
      }
    });
  }

  @ActivityCallback private synchronized void selected(PluginCall call, ActivityResult result) {
    boolean live = selecting;
    selecting = false;
    if (call == null) return;
    if (!live || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
      call.resolve(new JSObject());
      return;
    }
    Uri uri = result.getData().getData();
    if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) ||
        uri.getAuthority() == null || uri.getAuthority().startsWith(getContext().getPackageName() + ".")) {
      call.reject("Выберите документ вне профиля Pandora");
      return;
    }
    ticket = UUID.randomUUID().toString();
    target = uri;
    until = SystemClock.elapsedRealtime() + 90_000L;
    JSObject response = new JSObject();
    response.put("ticket", ticket);
    call.resolve(response);
  }

  @PluginMethod public void finish(PluginCall call) {
    final Uri uri;
    final boolean pdv;
    synchronized (this) {
      if (!(getActivity() instanceof MainActivity) || ticket == null || !ticket.equals(call.getString("ticket")) ||
          target == null || SystemClock.elapsedRealtime() > until) {
        call.reject("Выберите файл ещё раз");
        return;
      }
      uri = target;
      pdv = encrypted;
      target = null;
      ticket = null;
    }
    if (Boolean.TRUE.equals(call.getBoolean("cancel", false))) {
      call.resolve();
      return;
    }
    try {
      String text = call.getString("text");
      if (text == null || text.length() > VaultFiles.MAX_BYTES) throw new IOException("Invalid size");
      if (pdv) {
        JSONObject envelope = new JSONObject(text);
        if (!"pandora-vault".equals(envelope.optString("format")) || envelope.optInt("version") != 2 ||
            !"sync".equals(envelope.optString("kind")) || envelope.getJSONObject("payload").getString("ct").isEmpty()) {
          throw new IOException("Invalid export");
        }
      } else if (!text.startsWith("name,url,username,password,note,folder,type,favorite\r\n")) {
        throw new IOException("Invalid export");
      }
      ContentResolver resolver = getContext().getContentResolver();
      VerifiedExport.write(new VerifiedExport.Document() {
        @Override public OutputStream create() throws IOException { return resolver.openOutputStream(uri, "w"); }
        @Override public InputStream reopen() throws IOException { return resolver.openInputStream(uri); }
      }, text);
      call.resolve();
    } catch (Exception e) { call.reject("Не удалось подтвердить экспорт. Проверьте файл и свободное место"); }
  }
}
