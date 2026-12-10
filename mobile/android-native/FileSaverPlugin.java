package org.francestudent.chat;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.UUID;

@CapacitorPlugin(name = "FileSaver")
public class FileSaverPlugin extends Plugin {
    private static final int MAX_PREVIEW = 50 * 1024 * 1024;
    private static final long PREVIEW_TTL_MS = 24L * 60 * 60 * 1000;

    @PluginMethod public void save(PluginCall call) {
 String data = call.getString("data");
 if (data == null) { call.reject("Contenu du fichier manquant."); return; }
        String name = call.getString("name", "fichier.txt").replaceAll("[\\\\/\\p{Cntrl}]", "_");
        if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "fichier.txt";
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
 intent.setType(call.getString("mime", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, name);
 startActivityForResult(call, intent, "finishSave");
    }

    @ActivityCallback private void finishSave(PluginCall call, ActivityResult result) {
 if (call == null) return;
 Intent intent = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || intent == null || intent.getData() == null) {
     call.reject("Enregistrement annulé."); return;
        }
 Uri uri = intent.getData();
        try (OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
     if (output == null) throw new java.io.IOException("Destination indisponible");
            output.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
     output.flush();
            JSObject value = new JSObject(); value.put("path", uri.toString()); call.resolve(value);
 } catch (Exception error) {
     call.reject("Impossible d’enregistrer le fichier : " + error.getMessage());
        }
    }

    // Aperçu : le document est copié dans le cache puis ouvert par une application compatible.
    @PluginMethod public void preview(PluginCall call) {
        String base64 = call.getString("data");
        final byte[] bytes;
        try {
     bytes = base64 == null ? null : Base64.decode(base64, Base64.DEFAULT);
 } catch (IllegalArgumentException error) {
     call.reject("Le fichier est invalide ou dépasse 50 Mo."); return;
 }
        if (bytes == null || bytes.length > MAX_PREVIEW) { call.reject("Le fichier est invalide ou dépasse 50 Mo."); return; }
 String requested = call.getString("name", "document.pdf");
        String name = requested.replaceAll("[\\\\/\\p{Cntrl}]", "_");
 if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "document";
        Context context = getContext();
        try {
     File root = new File(context.getCacheDir(), "previews");
     purgeOld(root);
     File folder = new File(root, UUID.randomUUID().toString());
     if (!folder.mkdirs()) throw new java.io.IOException("Dossier temporaire indisponible");
     File file = new File(folder, name);
     try (FileOutputStream out = new FileOutputStream(file)) { out.write(bytes); out.flush(); }
     Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
     String extension = MimeTypeMap.getFileExtensionFromUrl(name.replace(" ", "_"));
     String mime = extension == null || extension.isEmpty() ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.toLowerCase(Locale.ROOT));
     Intent view = new Intent(Intent.ACTION_VIEW);
     view.setDataAndType(uri, mime == null ? "application/octet-stream" : mime);
     view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
     getActivity().startActivity(Intent.createChooser(view, name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            call.resolve();
        } catch (ActivityNotFoundException error) {
     call.reject("Ce format ne possède pas d’aperçu natif.");
        } catch (Exception error) {
     call.reject("Impossible d’ouvrir le document : " + error.getMessage());
 }
    }

    private void purgeOld(File root) {
        File[] folders = root.listFiles();
        if (folders == null) return;
        long limit = System.currentTimeMillis() - PREVIEW_TTL_MS;
        for (File folder : folders) {
     if (folder.lastModified() >= limit) continue;
     File[] children = folder.listFiles();
     if (children != null) for (File child : children) child.delete();
     folder.delete();
        }
    }
}
