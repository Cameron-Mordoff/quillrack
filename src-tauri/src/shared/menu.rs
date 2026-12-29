//! Builds the native menu bar from a list that the page sends, and tells the page what was picked.
//! The page owns the list, so menus and shortcuts cannot drift apart.

use std::sync::{Mutex, PoisonError};

use serde::Deserialize;
use tauri::{
    AppHandle, Manager,
    ipc::Channel,
    menu::{
        AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID,
    },
};

type Item = Box<dyn IsMenuItem<tauri::Wry>>;

/// Mirrors MenuEntry in src/shared/commands.ts.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MenuEntry {
    Command { id: String, title: String, shortcut: Option<String> },
    Native { item: NativeItem, title: Option<String> },
    Separator,
    Submenu { title: String, items: Vec<MenuEntry>, role: Option<Role> },
}

/// What the system does itself, with its own shortcut for it.
///
/// `Quit` ends the app without asking the window first on Windows, so use `CloseWindow` there.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NativeItem {
    About,
    BringAllToFront,
    CloseWindow,
    Copy,
    Cut,
    Fullscreen,
    Hide,
    HideOthers,
    Minimize,
    Paste,
    Quit,
    Services,
    ShowAll,
    Zoom,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// macOS adds the open windows to this menu.
    Window,
}

/// Gets the ID of every command that is picked in the menu.
#[derive(Default)]
pub struct MenuListener(Mutex<Option<Channel<String>>>);

/// For `Builder::on_menu_event`. Needs a managed `MenuListener`.
pub fn forward(app: &AppHandle, event: MenuEvent) {
    let listener = app.state::<MenuListener>();
    if let Some(channel) = &*listener.0.lock().unwrap_or_else(PoisonError::into_inner) {
        // This fails only if the page is gone, and then there is nobody to tell.
        let _ = channel.send(event.id().0.clone());
    }
}

/// Replaces the menu bar. Call it on the main thread, because each item is made there.
pub fn show(app: &AppHandle, entries: &[MenuEntry], ran: Channel<String>) -> tauri::Result<()> {
    let items = build_all(app, entries)?;
    app.set_menu(Menu::with_items(app, &borrow(&items))?)?;
    *app.state::<MenuListener>().0.lock().unwrap_or_else(PoisonError::into_inner) = Some(ran);
    Ok(())
}

fn build_all(app: &AppHandle, entries: &[MenuEntry]) -> tauri::Result<Vec<Item>> {
    entries.iter().map(|entry| build(app, entry)).collect()
}

fn borrow(items: &[Item]) -> Vec<&dyn IsMenuItem<tauri::Wry>> {
    items.iter().map(|item| &**item).collect()
}

fn build(app: &AppHandle, entry: &MenuEntry) -> tauri::Result<Item> {
    Ok(match entry {
        MenuEntry::Command { id, title, shortcut } => {
            Box::new(MenuItem::with_id(app, id, title, true, shortcut.as_deref())?)
        }
        MenuEntry::Separator => Box::new(PredefinedMenuItem::separator(app)?),
        MenuEntry::Submenu { title, items, role } => {
            let items = build_all(app, items)?;
            Box::new(match role {
                Some(Role::Window) => {
                    Submenu::with_id_and_items(app, WINDOW_SUBMENU_ID, title, true, &borrow(&items))?
                }
                None => Submenu::with_items(app, title, true, &borrow(&items))?,
            })
        }
        MenuEntry::Native { item, title } => Box::new(native(app, *item, title.as_deref())?),
    })
}

fn native(
    app: &AppHandle,
    item: NativeItem,
    title: Option<&str>,
) -> tauri::Result<PredefinedMenuItem<tauri::Wry>> {
    match item {
        NativeItem::About => {
            let package = app.package_info();
            let about = AboutMetadata {
                name: Some(package.name.clone()),
                version: Some(package.version.to_string()),
                ..Default::default()
            };
            PredefinedMenuItem::about(app, title, Some(about))
        }
        NativeItem::BringAllToFront => PredefinedMenuItem::bring_all_to_front(app, title),
        NativeItem::CloseWindow => PredefinedMenuItem::close_window(app, title),
        NativeItem::Copy => PredefinedMenuItem::copy(app, title),
        NativeItem::Cut => PredefinedMenuItem::cut(app, title),
        NativeItem::Fullscreen => PredefinedMenuItem::fullscreen(app, title),
        NativeItem::Hide => PredefinedMenuItem::hide(app, title),
        NativeItem::HideOthers => PredefinedMenuItem::hide_others(app, title),
        NativeItem::Minimize => PredefinedMenuItem::minimize(app, title),
        NativeItem::Paste => PredefinedMenuItem::paste(app, title),
        NativeItem::Quit => PredefinedMenuItem::quit(app, title),
        NativeItem::Services => PredefinedMenuItem::services(app, title),
        NativeItem::ShowAll => PredefinedMenuItem::show_all(app, title),
        NativeItem::Zoom => PredefinedMenuItem::maximize(app, title),
    }
}
