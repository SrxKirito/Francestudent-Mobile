fn main() {
    tauri_plugin::Builder::new(&["open", "export_file"])
        .android_path("android")
        .ios_path("ios")
        .build();
}
