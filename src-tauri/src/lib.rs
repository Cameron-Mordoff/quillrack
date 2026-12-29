mod error;
mod files;
#[cfg(feature = "harness")]
mod harness;
mod shared;

use tauri::{Manager, WebviewWindowBuilder};

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let backups = app.path().app_local_data_dir()?.join("backups");
            app.manage(files::Documents::new(shared::file_access::platform(backups)));
            // Not left to Tauri, which would open the window before `Documents` exists.
            for window in &app.config().app.windows {
                WebviewWindowBuilder::from_config(app.handle(), window)?.build()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            files::new_document,
            files::open_document,
            files::read_document,
            files::save_document,
            files::save_document_as,
            files::interrupted_saves,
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
