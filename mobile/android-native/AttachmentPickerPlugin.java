package org.francestudent.chat;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

// Sélecteurs explicites : ne passent pas par la feuille de choix du WebView.
@CapacitorPlugin(name = "AttachmentPicker")
public class AttachmentPickerPlugin extends Plugin {
    private static final int LIMIT = 50 * 1024 * 1024;
    private static final int MAX_PHOTOS = 10;
    private static final int MAX_SIDE = 2048;
    private static final String TOO_LARGE = "La sélection dépasse 50 Mo.";

    private final Object lock = new Object();
    private boolean busy;

    private static final class PickerException extends Exception {
        PickerException(String message) { super(message); }
    }

    @PluginMethod
    public void pickPhotos(PluginCall call) {
 Intent intent;
        if (Build.VERSION.SDK_INT >= 33) {
     intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
     intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MAX_PHOTOS);
        } else {
     intent = new Intent(Intent.ACTION_GET_CONTENT);
     intent.addCategory(Intent.CATEGORY_OPENABLE);
     intent.setType("image/*");
     intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        launch(call, intent, "photosPicked");
    }

    @PluginMethod
    public void pickFiles(PluginCall call) {
 Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
 intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        launch(call, intent, "filesPicked");
    }

    private void launch(PluginCall call, Intent intent, String callback) {
        synchronized (lock) {
            if (busy) { call.reject("Une sélection est déjà ouverte."); return; }
     busy = true;
 }
        try {
     startActivityForResult(call, intent, callback);
        } catch (Exception error) {
     release();
            call.reject("Impossible d’ouvrir le sélecteur : " + error.getMessage());
        }
    }

    private void release() {
 synchronized (lock) { busy = false; }
    }

    @ActivityCallback
    private void photosPicked(PluginCall call, ActivityResult result) {
        process(call, result, true);
    }

    @ActivityCallback
    private void filesPicked(PluginCall call, ActivityResult result) {
 process(call, result, false);
    }

    private List<Uri> uris(Intent data) {
 List<Uri> list = new ArrayList<>();
        if (data == null) return list;
 ClipData clip = data.getClipData();
        if (clip != null) {
     for (int i = 0; i < clip.getItemCount(); i++) {
         Uri uri = clip.getItemAt(i).getUri();
         if (uri != null) list.add(uri);
            }
        } else if (data.getData() != null) {
     list.add(data.getData());
        }
 return list;
    }

    private void process(PluginCall call, ActivityResult result, boolean photos) {
        if (call == null) { release(); return; }
        final Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
     release();
     JSObject empty = new JSObject();
     empty.put("files", new JSArray());
     call.resolve(empty);
     return;
        }
 final List<Uri> selection = uris(data);
 new Thread(() -> {
     try {
         JSArray files = photos ? readPhotos(selection) : readFiles(selection);
         JSObject value = new JSObject();
         value.put("files", files);
  call.resolve(value);
     } catch (PickerException error) {
  call.reject(error.getMessage());
            } catch (Exception error) {
  call.reject("Impossible de lire la sélection : " + error.getMessage());
     } finally {
         release();
     }
        }, "attachment-picker").start();
    }

    private String displayName(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
     if (cursor != null && cursor.moveToFirst()) {
         String name = cursor.getString(0);
  if (name != null && !name.isEmpty()) return name.replaceAll("[\\\\/\\p{Cntrl}]", "_");
            }
        } catch (Exception ignored) { }
        String last = uri.getLastPathSegment();
        return last == null || last.isEmpty() ? "fichier" : last.replaceAll("[\\\\/\\p{Cntrl}]", "_");
    }

    private long declaredSize(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.SIZE }, null, null, null)) {
     if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getLong(0);
        } catch (Exception ignored) { }
        return -1;
    }

    private JSArray readFiles(List<Uri> selection) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        JSArray files = new JSArray();
        int total = 0;
        for (Uri uri : selection) {
     long size = declaredSize(resolver, uri);
     if (size > LIMIT - total) throw new PickerException(TOO_LARGE);
     ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.max(size, 8192));
     try (InputStream in = resolver.openInputStream(uri)) {
         if (in == null) throw new PickerException("Impossible de lire ce fichier.");
  byte[] buffer = new byte[16384];
  int count;
  while ((count = in.read(buffer)) != -1) {
      total += count;
      if (total > LIMIT) throw new PickerException(TOO_LARGE);
      out.write(buffer, 0, count);
  }
     }
     String mime = resolver.getType(uri);
     JSObject item = new JSObject();
     item.put("name", displayName(resolver, uri));
            item.put("mime", mime == null ? "application/octet-stream" : mime);
     item.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
     files.put(item);
        }
        return files;
    }

    private JSArray readPhotos(List<Uri> selection) throws Exception {
 ContentResolver resolver = getContext().getContentResolver();
        JSArray files = new JSArray();
 int total = 0;
        int index = 0;
        for (Uri uri : selection) {
     if (index >= MAX_PHOTOS) break;
     Bitmap source = decode(resolver, uri);
     if (source == null) throw new PickerException("Impossible de lire cette photo.");
     float scale = Math.min(1f, (float) MAX_SIDE / Math.max(source.getWidth(), source.getHeight()));
     int width = Math.max(1, Math.round(source.getWidth() * scale));
     int height = Math.max(1, Math.round(source.getHeight() * scale));
     Bitmap flat = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(flat);
     canvas.drawColor(Color.WHITE);
            Matrix matrix = new Matrix();
     matrix.postScale((float) width / source.getWidth(), (float) height / source.getHeight());
     canvas.drawBitmap(source, matrix, null);
     source.recycle();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            flat.compress(Bitmap.CompressFormat.JPEG, 90, out);
     flat.recycle();
     byte[] jpeg = out.toByteArray();
            if (jpeg.length > LIMIT - total) throw new PickerException(TOO_LARGE);
            total += jpeg.length;
            index += 1;
     JSObject item = new JSObject();
            item.put("name", "photo-" + index + ".jpg");
     item.put("mime", "image/jpeg");
     item.put("data", Base64.encodeToString(jpeg, Base64.NO_WRAP));
     files.put(item);
        }
        return files;
    }

    // Décode en limitant la taille ; l'orientation EXIF est appliquée comme sur iPhone.
    private Bitmap decode(ContentResolver resolver, Uri uri) throws Exception {
        if (Build.VERSION.SDK_INT >= 28) {
     return ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri), (decoder, info, src) -> {
  decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
         int longest = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
  if (longest > MAX_SIDE) {
      float ratio = (float) MAX_SIDE / longest;
      decoder.setTargetSize(Math.max(1, Math.round(info.getSize().getWidth() * ratio)), Math.max(1, Math.round(info.getSize().getHeight() * ratio)));
         }
     });
        }
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream in = resolver.openInputStream(uri)) { BitmapFactory.decodeStream(in, null, bounds); }
        int sample = 1;
 while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sample;
 Bitmap bitmap;
        try (InputStream in = resolver.openInputStream(uri)) { bitmap = BitmapFactory.decodeStream(in, null, options); }
 if (bitmap == null) return null;
 int degrees = 0;
        if (Build.VERSION.SDK_INT >= 24) {
     try (InputStream in = resolver.openInputStream(uri)) {
         int orientation = new android.media.ExifInterface(in).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, android.media.ExifInterface.ORIENTATION_NORMAL);
         if (orientation == android.media.ExifInterface.ORIENTATION_ROTATE_90) degrees = 90;
  else if (orientation == android.media.ExifInterface.ORIENTATION_ROTATE_180) degrees = 180;
         else if (orientation == android.media.ExifInterface.ORIENTATION_ROTATE_270) degrees = 270;
     } catch (Exception ignored) { }
        }
        if (degrees == 0) return bitmap;
        Matrix rotate = new Matrix();
        rotate.postRotate(degrees);
        Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), rotate, true);
 bitmap.recycle();
        return rotated;
    }
}
