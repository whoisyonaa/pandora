package com.pandora.passwords;

import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileDescriptor;
import java.io.IOException;
import org.json.JSONObject;

@CapacitorPlugin(name = "PandoraFiles")
public final class PandoraFilesPlugin extends Plugin {
  private static final VaultFiles.Disk DISK = new VaultFiles.Disk() {
    @Override public boolean exists(File file) throws IOException {
      try {
        Os.stat(file.getAbsolutePath());
        return true;
      } catch (ErrnoException e) {
        if (e.errno == OsConstants.ENOENT) return false;
        throw new IOException("Unable to read metadata");
      }
    }

    @Override public void replace(File source, File target) throws IOException {
      try {
        Os.rename(source.getAbsolutePath(), target.getAbsolutePath());
      } catch (ErrnoException e) {
        throw new IOException("Cannot replace vault");
      }
      // Some devices do not support fsync on directory descriptors. Never report a
      // failed rename after committing it; the caller authenticates the new file again.
      try {
        // O_DIRECTORY is not part of Android's public OsConstants API. Check the
        // opened descriptor rather than racing a second pathname lookup.
        FileDescriptor dir = Os.open(target.getParent(), OsConstants.O_RDONLY | OsConstants.O_NOFOLLOW, 0);
        try {
          if (OsConstants.S_ISDIR(Os.fstat(dir).st_mode)) Os.fsync(dir);
        } finally { Os.close(dir); }
      } catch (ErrnoException ignored) { /* best effort for directory metadata */ }
    }
  };

  static VaultFiles forContext(android.content.Context context) { return new VaultFiles(context.getFilesDir(), DISK); }
  private VaultFiles files() { return forContext(getContext()); }

  @PluginMethod public void read(PluginCall call) {
    try {
      String text = files().read();
      JSObject result = new JSObject();
      result.put("text", text == null ? JSONObject.NULL : text);
      call.resolve(result);
    } catch (Exception e) { call.reject("Не удалось прочитать хранилище"); }
  }

  @PluginMethod public void write(PluginCall call) {
    try {
      if (!(getActivity() instanceof MainActivity)) throw new IOException("Read only");
      String text = call.getString("text");
      if (text == null || text.length() > VaultFiles.MAX_BYTES) throw new IOException("Invalid length");
      JSONObject envelope = new JSONObject(text);
      if (!"pandora-vault".equals(envelope.optString("format")) || envelope.optInt("version") != 2
          || !"local".equals(envelope.optString("kind"))) throw new IOException("Not a local vault");
      files().write(text, Boolean.TRUE.equals(call.getBoolean("preserve", false)), call.getString("expected"));
      call.resolve();
    } catch (Exception e) { call.reject("Не удалось сохранить хранилище. Проверьте свободное место"); }
  }

  @PluginMethod public void backups(PluginCall call) {
    try {
      JSArray list = new JSArray();
      for (File file : files().history()) {
        JSObject row = new JSObject();
        row.put("name", file.getName());
        row.put("mtime", file.lastModified());
        list.put(row);
      }
      JSObject result = new JSObject();
      result.put("entries", list);
      call.resolve(result);
    } catch (Exception e) { call.reject("Список копий недоступен"); }
  }

  @PluginMethod public void readBackup(PluginCall call) {
    try {
      JSObject result = new JSObject();
      result.put("text", files().readBackup(call.getString("name")));
      call.resolve(result);
    } catch (Exception e) { call.reject("Не удалось прочитать копию"); }
  }
}
