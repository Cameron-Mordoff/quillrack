fn main() {
    // Listing the commands makes Tauri deny them unless capabilities/main.json allows them.
    let commands = &["open_document", "read_document", "save_document", "close_document"];
    let manifest = tauri_build::AppManifest::new().commands(commands);
    let attributes = tauri_build::Attributes::new().app_manifest(manifest);
    if let Err(error) = tauri_build::try_build(attributes) {
        panic!("Tauri build script failed: {error:#}");
    }
}
