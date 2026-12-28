pub fn run() {
    if let Err(error) = tauri::Builder::default().run(tauri::generate_context!()) {
        eprintln!("Quillrack could not start: {error}");
        std::process::exit(1);
    }
}
