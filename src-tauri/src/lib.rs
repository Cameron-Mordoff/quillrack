mod error;
mod files;
#[cfg(feature = "harness")]
mod harness;
mod shared;

use tauri::{AppHandle, Manager, WebviewWindowBuilder, ipc::Channel};

use shared::menu;

/// Not async, so it runs on the main thread, where menus are made.
#[tauri::command]
fn set_menu(app: AppHandle, menu: Vec<menu::MenuEntry>, ran: Channel<String>) -> Result<(), String> {
    menu::show(&app, &menu, ran).map_err(|error| error.to_string())
}

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(menu::MenuListener::default())
        .on_menu_event(menu::forward)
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
            set_menu,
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
        ])
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("Quillrack could not start: {error}");
        std::process::exit(1);
    }
}
