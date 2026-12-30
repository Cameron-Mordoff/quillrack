mod error;
mod files;
#[cfg(feature = "harness")]
mod harness;
mod shared;
mod window;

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
        .manage(window::Unsaved::default())
        .on_menu_event(window::on_menu)
        .on_window_event(window::on_event)
        .setup(|app| {
            let backups = app.path().app_local_data_dir()?.join("backups");
            app.manage(files::Documents::new(shared::file_access::platform(backups)));
            // Not left to Tauri, which would open the window before `Documents` exists.
            for window in &app.config().app.windows {
                WebviewWindowBuilder::from_config(app.handle(), window)?.build()?;
            }
            #[cfg(target_os = "macos")]
            window::ask_before_quitting(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_menu,
            files::new_document,
            files::open_licenses,
            files::open_documents,
            files::reopen_closed_document,
            files::read_document,
            files::save_document,
            files::save_document_as,
            files::ask_to_save,
            files::interrupted_saves,
            files::reopen_document_as,
            files::convert_document,
            files::close_document,
            window::set_unsaved,
            window::set_title,
            window::close_window,
            window::quit,
            #[cfg(feature = "harness")]
            harness::harness_scenario,
            #[cfg(feature = "harness")]
            harness::harness_report,
            #[cfg(feature = "harness")]
            harness::harness_close,
        ])
        .build(tauri::generate_context!());

    let app = match result {
        Ok(app) => app,
        Err(error) => {
            eprintln!("Quillrack could not start: {error}");
            std::process::exit(1);
        }
    };
    app.run(|_app, _event| {
        // A click on the Dock icon.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = _event {
            window::reopen(_app);
        }
    });
}
