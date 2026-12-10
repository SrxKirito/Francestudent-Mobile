# Règles R8 ajoutées au projet Android généré par Tauri (copiées par scripts/android-native.cjs).
#
# Scan du QR code France IDE : le plugin barcode-scanner s'appuie sur ML Kit (CameraX + Google Play services).
# ML Kit retrouve ses composants par réflexion ; en version release, R8 les renomme ou les retire et le premier
# traitement d'image plante l'app (NullPointerException dans mlkit_vision_common.zzkx.<init>).
-keep class com.google.mlkit.** { *; }
-keep interface com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_** { *; }
-keep class com.google.android.gms.vision.** { *; }
-keep class com.google.firebase.components.** { *; }
-keep class * implements com.google.firebase.components.ComponentRegistrar { *; }
-keep class app.tauri.barcodescanner.** { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.internal.mlkit_**
