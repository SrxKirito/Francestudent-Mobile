package org.francestudent.chat;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Iterator;
import java.util.UUID;
import org.json.JSONObject;

// Les octets restent dans le processus natif lorsque JavaScript est suspendu.
@CapacitorPlugin(
    name = "ChatStream",
    permissions = { @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }) }
)
public class ChatStreamPlugin extends Plugin {
    private static final int MAX_BUFFER = 32 * 1024 * 1024;
    private static final int MAX_PENDING_LINE = 1024 * 1024;
    private static final String CHANNEL = "reply-ready";
    private static final String PREFS = "francestudent-stream";
    private static final String PREF_NOTIFICATIONS = "completion-notifications";

    private final Object lock = new Object();
    private final ArrayDeque<byte[]> chunks = new ArrayDeque<>();
    private int buffered;
    private String streamId = "";
    private boolean running;
    private boolean finished;
    private boolean cancelled;
    private boolean appActive = true;
    private boolean wasBackgrounded;
    private String failure;
    private PluginCall readCall;
    private PluginCall startCall;
    private HttpURLConnection connection;

    // Analyse des événements SSE pour la notification de fin de réponse.
    private final ByteArrayOutputStream pendingBytes = new ByteArrayOutputStream();
    private String event = "";
    private String payload = "";
    private String chatId = "";
    private boolean notified;

    @Override
    protected void handleOnPause() {
 synchronized (lock) {
     appActive = false;
     if (running) wasBackgrounded = true;
 }
    }

    @Override
    protected void handleOnResume() {
        synchronized (lock) { appActive = true; }
    }

    @Override
    protected void handleOnDestroy() {
 HttpURLConnection open;
        synchronized (lock) {
            cancelled = true;
     open = connection;
        }
        if (open != null) open.disconnect();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private boolean canNotify() {
        if (Build.VERSION.SDK_INT >= 33
     && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    @PluginMethod
    public void configureNotifications(PluginCall call) {
        if (Boolean.FALSE.equals(call.getBoolean("enabled"))) {
     prefs().edit().putBoolean(PREF_NOTIFICATIONS, false).apply();
     JSObject result = new JSObject();
     result.put("enabled", false);
     call.resolve(result);
     return;
        }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
     requestPermissionForAlias("notifications", call, "notificationsPermissionResult");
     return;
        }
        finishNotificationSetup(call);
    }

    @PermissionCallback
    private void notificationsPermissionResult(PluginCall call) {
        finishNotificationSetup(call);
    }

    private void finishNotificationSetup(PluginCall call) {
 boolean granted = canNotify();
        prefs().edit().putBoolean(PREF_NOTIFICATIONS, granted).apply();
        JSObject result = new JSObject();
        result.put("enabled", granted);
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
 String method = call.getString("method", "POST");
 String value = call.getString("url", "");
        Uri uri = Uri.parse(value);
 String path = uri.getPath() == null ? "" : uri.getPath();
 boolean valid = "https".equals(uri.getScheme())
     && "api.francestudent.ai".equals(uri.getHost())
     && uri.getPort() == -1
     && (("POST".equals(method) && path.equals("/chats/stream"))
         || ("GET".equals(method) && path.matches("^/chats/[^/]+/stream$")));
        if (!valid) { call.reject("Adresse de génération invalide."); return; }

        final String id = UUID.randomUUID().toString();
        synchronized (lock) {
     if (running) { call.reject("Une réponse est déjà en cours."); return; }
     streamId = id;
     chunks.clear();
     buffered = 0;
     finished = false;
     cancelled = false;
     failure = null;
     running = true;
     startCall = call;
            wasBackgrounded = !appActive;
     pendingBytes.reset();
     event = "";
            payload = "";
     chatId = "";
     notified = false;
        }
        final JSObject headers = call.getObject("headers", new JSObject());
        final String body = call.getString("body", "");
        Thread worker = new Thread(() -> run(id, method, value, headers, body), "chat-stream");
        worker.setDaemon(true);
        worker.start();
    }

    private void run(String id, String method, String url, JSObject headers, String body) {
        HttpURLConnection conn = null;
 try {
            conn = (HttpURLConnection) new URL(url).openConnection();
     conn.setInstanceFollowRedirects(false);
     conn.setRequestMethod(method);
            conn.setConnectTimeout(30_000);
     conn.setReadTimeout(330_000);
     Iterator<String> keys = headers.keys();
     while (keys.hasNext()) {
  String key = keys.next();
  Object header = headers.opt(key);
         if (header instanceof String) conn.setRequestProperty(key, (String) header);
     }
     synchronized (lock) {
  if (!id.equals(streamId) || cancelled) { conn.disconnect(); return; }
         connection = conn;
     }
     if ("POST".equals(method)) {
  byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
  conn.setDoOutput(true);
  conn.setFixedLengthStreamingMode(bytes.length);
  try (OutputStream out = conn.getOutputStream()) { out.write(bytes); }
     }
     int status = conn.getResponseCode();
     synchronized (lock) {
  if (!id.equals(streamId) || cancelled) return;
  if (startCall != null) {
      JSObject result = new JSObject();
      result.put("id", id);
      result.put("status", status);
      result.put("backgrounded", wasBackgrounded);
      startCall.resolve(result);
      startCall = null;
  }
     }
     InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
     if (in != null) {
         try {
      byte[] buffer = new byte[8192];
      int count;
      while ((count = in.read(buffer)) != -1) {
   if (!push(id, Arrays.copyOf(buffer, count))) break;
      }
         } finally { in.close(); }
     }
     complete(id, null);
        } catch (Exception error) {
     String message = error.getMessage();
     complete(id, message == null || message.isEmpty() ? "Connexion interrompue." : message);
        } finally {
     if (conn != null) conn.disconnect();
        }
    }

    private boolean push(String id, byte[] data) {
 synchronized (lock) {
     if (!id.equals(streamId) || cancelled) return false;
     if (buffered + data.length > MAX_BUFFER) {
  failure = "La réponse dépasse la capacité du tampon.";
         return false;
     }
     chunks.addLast(data);
     buffered += data.length;
     flush();
     inspectCompletion(data);
     return true;
        }
    }

    private void complete(String id, String error) {
        synchronized (lock) {
     if (!id.equals(streamId) || cancelled) return;
            if (failure == null) failure = error;
     finished = true;
     running = false;
     connection = null;
     if (startCall != null) {
  JSObject result = new JSObject();
         result.put("status", 0);
         result.put("error", failure != null ? failure : "Connexion interrompue.");
         result.put("backgrounded", wasBackgrounded);
         startCall.resolve(result);
  startCall = null;
     }
     flush();
 }
    }

    @PluginMethod
    public void read(PluginCall call) {
        synchronized (lock) {
     if (!streamId.equals(call.getString("id"))) { call.reject("Flux expiré."); return; }
     if (readCall != null) { call.reject("Lecture déjà en cours."); return; }
     readCall = call;
     flush();
        }
    }

    // À appeler avec `lock` détenu.
    private void flush() {
        PluginCall call = readCall;
 if (call == null) return;
 JSObject result = new JSObject();
        if (!chunks.isEmpty()) {
     byte[] chunk = chunks.removeFirst();
            buffered -= chunk.length;
     readCall = null;
     result.put("data", Base64.encodeToString(chunk, Base64.NO_WRAP));
     result.put("done", false);
     call.resolve(result);
        } else if (finished) {
            readCall = null;
     result.put("done", true);
     result.put("backgrounded", wasBackgrounded);
     if (failure != null) result.put("error", failure);
     call.resolve(result);
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
 HttpURLConnection open = null;
        synchronized (lock) {
            if (streamId.equals(call.getString("id"))) {
  cancelled = true;
  running = false;
         finished = true;
         chunks.clear();
         buffered = 0;
         open = connection;
  connection = null;
  if (startCall != null) {
      JSObject result = new JSObject();
      result.put("status", 0);
      result.put("error", "Connexion interrompue.");
      result.put("backgrounded", wasBackgrounded);
      startCall.resolve(result);
      startCall = null;
  }
  flush();
     }
        }
        if (open != null) {
     final HttpURLConnection toClose = open;
     new Thread(toClose::disconnect, "chat-stream-cancel").start();
 }
        call.resolve();
    }

    // À appeler avec `lock` détenu.
    private void inspectCompletion(byte[] data) {
        pendingBytes.write(data, 0, data.length);
        byte[] all = pendingBytes.toByteArray();
        int start = 0;
 for (int i = 0; i < all.length; i++) {
     if (all[i] != 10) continue;
     String line = new String(all, start, i - start, StandardCharsets.UTF_8).trim();
     start = i + 1;
     handleLine(line);
        }
 pendingBytes.reset();
        if (start < all.length && all.length - start <= MAX_PENDING_LINE) pendingBytes.write(all, start, all.length - start);
    }

    private void handleLine(String line) {
        if (line.startsWith("event:")) {
     event = line.substring(6).trim();
        } else if (line.startsWith("data:") && ("stream.open".equals(event) || "completed".equals(event) || "response.completed".equals(event))) {
     payload += line.substring(5).trim();
        } else if (line.isEmpty()) {
     JSONObject json = null;
     try { if (!payload.isEmpty()) json = new JSONObject(payload); } catch (Exception ignored) { json = null; }
     if (json != null && !json.isNull("chat_id")) {
         String id = json.optString("chat_id", "");
         if (!id.isEmpty()) chatId = id;
     }
     JSONObject response = json == null ? null : json.optJSONObject("response");
     boolean failed = (json != null && json.has("error") && !json.isNull("error"))
         || (response != null && response.has("error") && !response.isNull("error"));
            boolean done = "completed".equals(event) || "response.completed".equals(event);
     if (done && !failed && !notified) {
  notified = true;
  if (!appActive && prefs().getBoolean(PREF_NOTIFICATIONS, false)) notifyReady();
     }
     event = "";
     payload = "";
 }
    }

    @SuppressLint("MissingPermission")
    private void notifyReady() {
        if (!canNotify()) return;
        Context context = getContext();
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && manager != null && manager.getNotificationChannel(CHANNEL) == null) {
     manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Réponses prêtes", NotificationManager.IMPORTANCE_DEFAULT));
 }
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        PendingIntent open = launch == null ? null
     : PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String key = "reply-" + (chatId.isEmpty() ? streamId : chatId);
 NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL)
     .setSmallIcon(android.R.drawable.stat_notify_chat)
     .setContentTitle("FranceStudent")
     .setContentText("Ta réponse est prête. Ouvre l’app pour la retrouver.")
            .setAutoCancel(true)
     .setPriority(NotificationCompat.PRIORITY_DEFAULT);
        if (open != null) builder.setContentIntent(open);
        NotificationManagerCompat.from(context).notify(key.hashCode(), builder.build());
    }
}
