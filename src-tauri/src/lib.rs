mod error;
mod files;
#[cfg(feature = "harness")]
mod harness;
mod recent;
mod session;
mod settings;
mod shared;
mod window;

use tauri::{AppHandle, Manager, RunEvent, ipc::Channel};

use shared::menu;

/// Not async, so it runs on the main thread, where menus are made.
#[tauri::command]
fn set_menu(app: AppHandle, menu: Vec<menu::MenuEntry>, ran: Channel<String>) -> Result<(), String> {
    menu::show(&app, &menu, ran).map_err(|error| error.to_string())
}

/// For a submenu that has an ID.
#[tauri::command]
fn set_menu_items(app: AppHandle, id: &str, items: Vec<menu::MenuEntry>) -> Result<(), String> {
    menu::refill(&app, id, &items).map_err(|error| error.to_string())
}

#[tauri::command]
fn check_menu_item(app: AppHandle, id: &str, checked: bool) -> Result<(), String> {
    menu::check(&app, id, checked).map_err(|error| error.to_string())
}

pub fn run() {
    let builder = tauri::Builder::default();
    // Has to be the first plugin. macOS starts an app only once by itself, and the plugin does not
    // work in its sandbox. If two still run, the lock in the session folder protects the files.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _arguments, _folder| {
        window::bring_to_front(app);
    }));
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| window::reload(webview.app_handle()));

    let result = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(menu::MenuListener::default())
        .manage(files::Dropped::default())
        .manage(window::Unsaved::default())
        .manage(window::Asked::default())
        .manage(window::Crashes::default())
        .on_menu_event(window::on_menu)
        .on_window_event(window::on_event)
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            #[cfg(feature = "harness")]
            let data = harness::data_folder(data);
            app.manage(files::Documents::new(shared::file_access::platform(data.join("backups"))));
            app.manage(shared::settings_file::SettingsFile::new(
                data.join("settings.json"),
                shared::file_access::platform(data.join("backups")),
            ));
            app.manage(session::Session::new(data.join("session")));
            app.manage(recent::Recent::new(data.join("recent.json")));
            app.manage(shared::window_place::WindowPlace::new(data.join("window.json")));
            // Not left to Tauri, which would open the window before `Documents` exists.
            for window in &app.config().app.windows {
                window::open(app.handle(), &settings::prepare(app.handle(), window))?;
            }
            #[cfg(target_os = "macos")]
            window::ask_before_quitting(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session::start,
            set_menu,
            set_menu_items,
            check_menu_item,
            files::new_document,
            files::open_licenses,
            files::open_documents,
            files::open_dropped,
            files::reopen_closed_document,
            files::read_document,
            files::save_document,
            files::save_document_as,
            files::check_documents,
            files::read_newer,
            files::accept_newer,
            files::keep_mine,
            files::ask_to_save,
            files::ask_to_write_again,
            files::open_backups,
            files::reopen_document_as,
            files::convert_document,
            files::close_document,
            session::load_document,
            session::read_draft,
            session::save_draft,
            session::save_session,
            recent::read_recent,
            recent::open_recent,
            recent::clear_recent_files,
            recent::note_command,
            settings::read_settings,
            settings::save_settings,
            settings::open_settings,
            settings::set_theme,
            window::set_unsaved,
            window::set_title,
            window::close_window,
            window::quit,
            window::quitting,
            #[cfg(feature = "harness")]
            harness::harness_scenario,
            #[cfg(feature = "harness")]
            harness::harness_report,
            #[cfg(feature = "harness")]
            harness::harness_close,
            #[cfg(feature = "harness")]
            harness::harness_place,
            #[cfg(feature = "harness")]
            harness::harness_write,
            #[cfg(feature = "harness")]
            harness::harness_append,
            #[cfg(feature = "harness")]
            harness::harness_checked,
            #[cfg(feature = "harness")]
            harness::harness_drop,
            #[cfg(feature = "harness")]
            harness::harness_submenu,
        ])
        .build(tauri::generate_context!());

    let app = match result {
        Ok(app) => app,
        Err(error) => {
            eprintln!("Quillrack could not start: {error}");
            std::process::exit(1);
        }
    };
    app.run(|app, event| match event {
        RunEvent::Exit => window::on_exit(app),
        // A click on the Dock icon.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => window::reopen(app),
        _ => {}
    });
}
