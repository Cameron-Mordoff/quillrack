mod error;
mod files;
#[cfg(feature = "harness")]
mod harness;
mod session;
mod shared;
mod window;

use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder, ipc::Channel};

use shared::menu;

/// Not async, so it runs on the main thread, where menus are made.
#[tauri::command]
fn set_menu(app: AppHandle, menu: Vec<menu::MenuEntry>, ran: Channel<String>) -> Result<(), String> {
    menu::show(&app, &menu, ran).map_err(|error| error.to_string())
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
        .manage(window::Unsaved::default())
        .manage(window::Crashes::default())
        .on_menu_event(window::on_menu)
        .on_window_event(window::on_event)
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            #[cfg(feature = "harness")]
            let data = harness::data_folder(data);
            app.manage(files::Documents::new(shared::file_access::platform(data.join("backups"))));
            app.manage(session::Session::new(data.join("session")));
            // Not left to Tauri, which would open the window before `Documents` exists.
            for window in &app.config().app.windows {
                let window = WebviewWindowBuilder::from_config(app.handle(), window)?.build()?;
                #[cfg(windows)]
                window::watch_page(&window)?;
                #[cfg(not(windows))]
                let _ = window;
            }
            #[cfg(target_os = "macos")]
            window::ask_before_quitting(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session::start,
            set_menu,
            files::new_document,
            files::open_licenses,
            files::open_documents,
            files::reopen_closed_document,
            files::read_document,
            files::save_document,
            files::save_document_as,
            files::ask_to_save,
            files::open_backups,
            files::reopen_document_as,
            files::convert_document,
            files::close_document,
            session::read_draft,
            session::save_draft,
            session::save_session,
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
    app.run(|app, event| match event {
        RunEvent::Exit => app.state::<session::Session>().end(),
        // A click on the Dock icon.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => window::reopen(app),
        _ => {}
    });
}
