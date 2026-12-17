package com.pandora.passwords;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.*;
import org.json.JSONObject;

@CapacitorPlugin(name = "PandoraNetwork")
public final class PandoraNetworkPlugin extends Plugin {
  // A stalled DNS lookup or icon request must not delay vault synchronization.
  // Retire idle workers instead of keeping four permanent Android threads.
  private static ThreadPoolExecutor pool(int queue) {
    ThreadPoolExecutor executor = new ThreadPoolExecutor(
        2, 2, 15, TimeUnit.SECONDS, new ArrayBlockingQueue<>(queue), new ThreadPoolExecutor.AbortPolicy());
    executor.allowCoreThreadTimeOut(true);
    return executor;
  }
  private final ThreadPoolExecutor icons = pool(2);
  private final ThreadPoolExecutor sync = pool(4);

  @Override protected void handleOnDestroy() {
    icons.shutdownNow();
    sync.shutdownNow();
  }

  @PluginMethod public void favicon(PluginCall call) {
    String host = call.getString("host");
    if (!DirectFavicon.eligible(host)) { call.resolve(new JSObject()); return; }
    try {
      icons.execute(() -> {
        JSObject result = new JSObject();
        try {
          DirectFavicon.Icon icon = DirectFavicon.fetch(host);
          if (icon != null) result.put("icon", "data:" + icon.mime + ";base64," + Base64.encodeToString(icon.bytes, Base64.NO_WRAP));
        } catch (Exception ignored) { /* missing or unverified icon: local monogram */ }
        call.resolve(result);
      });
    } catch (RejectedExecutionException busy) { call.resolve(new JSObject()); }
  }

  @PluginMethod public void request(PluginCall call) {
    try {
      sync.execute(() -> {
        try {
          JSObject headers = call.getObject("headers", new JSObject());
          Map<String, String> fields = new HashMap<>();
          Iterator<String> names = headers.keys();
          while (names.hasNext()) {
            String key = names.next();
            fields.put(key, headers.getString(key));
          }
          SyncTransport.Result reply = SyncTransport.execute(call.getString("method"), call.getString("url"), fields, call.getString("body"));
          JSObject result = new JSObject();
          result.put("status", reply.status);
          result.put("headers", new JSONObject(reply.headers));
          result.put("body", reply.body);
          call.resolve(result);
        } catch (Exception e) { call.reject("Нет связи с сервером"); }
      });
    } catch (RejectedExecutionException busy) { call.reject("Сеть занята. Повторите позже"); }
  }
}
