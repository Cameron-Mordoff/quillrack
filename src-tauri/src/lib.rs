mod error;
mod files;
#[cfg(feature = "harness")]
mod harness;
mod shared;

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(files::Documents::new(shared::file_access::platform()))
        .invoke_handler(tauri::generate_handler![
            files::open_document,
            files::read_document,
            files::save_document,
            files::reopen_document_as,
            files::convert_document,
            files::close_document,
            #[cfg(feature = "harness")]
            harness::harness_scenario,
            #[cfg(feature = "harness")]
            harness::harness_report,
            #[cfg(feature = "harness")]
            harness::harness_menu,
        ])
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("Quillrack could not start: {error}");
        std::process::exit(1);
    }
}
