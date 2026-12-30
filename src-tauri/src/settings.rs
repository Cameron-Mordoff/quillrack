//! The commands for the settings. The page knows what they mean: see src/lib/settings.

use serde::Deserialize;
use tauri::{AppHandle, Manager, State, Theme, WebviewWindow, utils::config::WindowConfig};

use crate::{
    error::AppError,
    files::{DocumentInfo, Documents},
    shared::settings_file::{Contents, SettingsFile, WriteError},
};

#[tauri::command(async)]
pub fn read_settings(settings: State<'_, SettingsFile>) -> Contents {
    settings.read()
}

/// `before` is the text that the page has seen, or nothing if there was no file. Fails if that is out of
/// date.
#[tauri::command(async)]
pub fn save_settings(
    text: String,
    before: Option<String>,
    settings: State<'_, SettingsFile>,
) -> Result<(), AppError> {
    settings.write(&text, before.as_deref()).map_err(|error| match error {
        WriteError::Changed => AppError::SettingsChanged,
        WriteError::Failed(source) => AppError::Settings { source },
    })
}

/// Opens the file in a tab, like any other file.
#[tauri::command(async)]
pub fn open_settings(
    settings: State<'_, SettingsFile>,
    documents: State<'_, Documents>,
) -> Result<DocumentInfo, AppError> {
    documents.open(settings.path())
}

#[derive(Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    Light,
    Dark,
    #[default]
    System,
}

impl Look {
    fn theme(self) -> Option<Theme> {
        match self {
            Self::Light => Some(Theme::Light),
            Self::Dark => Some(Theme::Dark),
            Self::System => None,
        }
    }
}

/// Before the page is there, so that the window does not start in other colors. The page checks the
/// settings properly after that.
pub fn prepare(app: &AppHandle, config: &WindowConfig) -> WindowConfig {
    let contents = app.state::<SettingsFile>().read();
    WindowConfig { theme: contents.valid().map(look_in).unwrap_or_default().theme(), ..config.clone() }
}

fn look_in(text: &str) -> Look {
    #[derive(Default, Deserialize)]
    struct Early {
        #[serde(default)]
        theme: String,
    }
    let early: Early = serde_json::from_str(text).unwrap_or_default();
    match early.theme.to_lowercase().as_str() {
        "light" => Look::Light,
        "dark" => Look::Dark,
        _ => Look::System,
    }
}

/// For the title bar, the menu and the dialogs. The page has colors of its own.
#[tauri::command]
pub fn set_theme(theme: Look, window: WebviewWindow) -> Result<(), String> {
    window.set_theme(theme.theme()).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_starts_in_the_same_colors_as_the_page() {
        let theme = |text| look_in(text).theme();
        assert_eq!(theme(r#"{"fontSize": 13, "theme": "dark"}"#), Some(Theme::Dark));
        assert_eq!(theme(r#"{"theme": "Light"}"#), Some(Theme::Light));
        for other in ["{}", r#"{"theme": "system"}"#, r#"{"theme": "blue"}"#, r#"{"theme": 1}"#, "[]"] {
            assert_eq!(theme(other), None, "{other}");
        }
    }
}
