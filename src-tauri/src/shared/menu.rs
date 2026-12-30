//! Builds the native menu bar from a list that the page sends, and tells the page what was picked.
//! The page owns the list, so menus and shortcuts cannot drift apart.

use std::sync::{Mutex, PoisonError};

use serde::Deserialize;
use tauri::{
    AppHandle, Manager,
    ipc::Channel,
    menu::{
        AboutMetadata, CheckMenuItem, HELP_SUBMENU_ID, IsMenuItem, Menu, MenuItem, MenuItemKind,
        PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID,
    },
};

type Item = Box<dyn IsMenuItem<tauri::Wry>>;

/// Mirrors MenuEntry in src/shared/commands.ts.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MenuEntry {
    /// `checked` is only there for something that is on or off.
    Command {
        id: String,
        title: String,
        shortcut: Option<String>,
        checked: Option<bool>,
    },
    Native {
        item: NativeItem,
        title: Option<String>,
    },
    Separator,
    /// One with an `id` can get other items later. See `refill`.
    Submenu {
        title: String,
        items: Vec<MenuEntry>,
        role: Option<Role>,
        id: Option<String>,
    },
}

/// What the system does itself, with its own shortcut for it.
///
/// Closing and quitting are missing on purpose: they have to ask about unsaved changes first.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NativeItem {
    About,
    BringAllToFront,
    Copy,
    Cut,
    Fullscreen,
    Hide,
    HideOthers,
    Minimize,
    Paste,
    Services,
    ShowAll,
    Zoom,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// macOS adds the open windows to this menu.
    Window,
    /// macOS adds a search box for menu items to this menu.
    Help,
}

/// Gets the ID of every command that is picked in the menu.
#[derive(Default)]
pub struct MenuListener(Mutex<Option<Channel<String>>>);

/// Runs a command in the page, as if it was picked in the menu. Returns false if the page is not
/// listening yet. Needs a managed `MenuListener`.
pub fn run(app: &AppHandle, id: &str) -> bool {
    let listener = app.state::<MenuListener>();
    let channel = listener.0.lock().unwrap_or_else(PoisonError::into_inner);
    channel.as_ref().is_some_and(|channel| channel.send(id.to_owned()).is_ok())
}

/// Replaces the menu bar. Call it on the main thread, because each item is made there.
pub fn show(app: &AppHandle, entries: &[MenuEntry], ran: Channel<String>) -> tauri::Result<()> {
    let items = build_all(app, entries)?;
    app.set_menu(Menu::with_items(app, &borrow(&items))?)?;
    *app.state::<MenuListener>().0.lock().unwrap_or_else(PoisonError::into_inner) = Some(ran);
    Ok(())
}

/// Sets the check mark of a command. The system also changes it by itself when someone picks the item.
pub fn check(app: &AppHandle, id: &str, checked: bool) -> tauri::Result<()> {
    let Some(menu) = app.menu() else { return Ok(()) };
    match find(menu.items()?, id)? {
        Some(MenuItemKind::Check(item)) => item.set_checked(checked),
        _ => Ok(()),
    }
}

/// Replaces what is in a submenu, and leaves the rest of the menu bar as it is.
pub fn refill(app: &AppHandle, id: &str, entries: &[MenuEntry]) -> tauri::Result<()> {
    let Some(menu) = app.menu() else { return Ok(()) };
    let Some(MenuItemKind::Submenu(submenu)) = find(menu.items()?, id)? else { return Ok(()) };
    let items = build_all(app, entries)?;
    for item in submenu.items()? {
        submenu.remove(&item)?;
    }
    submenu.append_items(&borrow(&items))
}

/// Also looks inside of submenus.
pub fn find(
    items: Vec<MenuItemKind<tauri::Wry>>,
    id: &str,
) -> tauri::Result<Option<MenuItemKind<tauri::Wry>>> {
    for item in items {
        if item.id() == id {
            return Ok(Some(item));
        }
        if let MenuItemKind::Submenu(submenu) = &item
            && let Some(found) = find(submenu.items()?, id)?
        {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

fn build_all(app: &AppHandle, entries: &[MenuEntry]) -> tauri::Result<Vec<Item>> {
    entries.iter().map(|entry| build(app, entry)).collect()
}

fn borrow(items: &[Item]) -> Vec<&dyn IsMenuItem<tauri::Wry>> {
    items.iter().map(|item| &**item).collect()
}

fn build(app: &AppHandle, entry: &MenuEntry) -> tauri::Result<Item> {
    Ok(match entry {
        MenuEntry::Command { id, title, shortcut, checked } => {
            let item = |shortcut: Option<&str>| -> tauri::Result<Item> {
                Ok(match *checked {
                    Some(on) => Box::new(CheckMenuItem::with_id(app, id, title, true, on, shortcut)?),
                    None => Box::new(MenuItem::with_id(app, id, title, true, shortcut)?),
                })
            };
            // The user can choose a key that native menus do not know. It still works in the page.
            item(shortcut.as_deref()).or_else(|_| item(None))?
        }
        MenuEntry::Separator => Box::new(PredefinedMenuItem::separator(app)?),
        MenuEntry::Submenu { title, items, role, id } => {
            let items = build_all(app, items)?;
            let id = match role {
                Some(Role::Window) => Some(WINDOW_SUBMENU_ID),
                Some(Role::Help) => Some(HELP_SUBMENU_ID),
                None => id.as_deref(),
            };
            Box::new(match id {
                Some(id) => Submenu::with_id_and_items(app, id, title, true, &borrow(&items))?,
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
        NativeItem::Copy => PredefinedMenuItem::copy(app, title),
        NativeItem::Cut => PredefinedMenuItem::cut(app, title),
        NativeItem::Fullscreen => PredefinedMenuItem::fullscreen(app, title),
        NativeItem::Hide => PredefinedMenuItem::hide(app, title),
        NativeItem::HideOthers => PredefinedMenuItem::hide_others(app, title),
        NativeItem::Minimize => PredefinedMenuItem::minimize(app, title),
        NativeItem::Paste => PredefinedMenuItem::paste(app, title),
        NativeItem::Services => PredefinedMenuItem::services(app, title),
        NativeItem::ShowAll => PredefinedMenuItem::show_all(app, title),
        NativeItem::Zoom => PredefinedMenuItem::maximize(app, title),
    }
}
