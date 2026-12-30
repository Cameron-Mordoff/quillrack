//! Remembers where a window was and how large, and puts it back there at the next start.

use std::{
    fs,
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, WebviewWindow, Window};

/// How much of the title bar has to be on a screen, or the user could not reach the window.
const REACHABLE: f64 = 80.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The size includes the frame. Without it, a menu that is added later would make the window a little
/// smaller at every start.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    /// Where the window is when it is not maximized.
    #[serde(flatten)]
    area: Area,
    maximized: bool,
}

/// The pixels in one unit. Windows counts pixels across all screens. macOS counts points, because
/// screens with different resolutions would overlap otherwise.
fn unit(scale_factor: f64) -> f64 {
    if cfg!(target_os = "macos") { scale_factor } else { 1.0 }
}

/// The new place, or `None` if the window is where it should not come back to.
fn place_of(window: &Window, before: Option<Place>) -> tauri::Result<Option<Place>> {
    if window.is_minimized()? || window.is_fullscreen()? || !window.is_visible()? {
        return Ok(None);
    }
    if window.is_maximized()? {
        return Ok(before.map(|before| Place { maximized: true, ..before }));
    }
    let unit = unit(window.scale_factor()?);
    let (position, size) = (window.outer_position()?, window.outer_size()?);
    let area = Area {
        x: f64::from(position.x) / unit,
        y: f64::from(position.y) / unit,
        width: f64::from(size.width) / unit,
        height: f64::from(size.height) / unit,
    };
    Ok(Some(Place { area, maximized: false }))
}

/// Whether the user could grab the title bar of a window on one of the screens.
fn is_reachable(window: Area, screens: &[Area]) -> bool {
    screens.iter().any(|screen| {
        let visible = (window.x + window.width).min(screen.x + screen.width) - window.x.max(screen.x);
        let is_in_height = window.y >= screen.y && window.y + REACHABLE / 2.0 <= screen.y + screen.height;
        visible >= REACHABLE && is_in_height
    })
}

fn screens(window: &WebviewWindow) -> tauri::Result<Vec<Area>> {
    let screens = window.available_monitors()?.into_iter().map(|monitor| {
        let (area, unit) = (monitor.work_area(), unit(monitor.scale_factor()));
        Area {
            x: f64::from(area.position.x) / unit,
            y: f64::from(area.position.y) / unit,
            width: f64::from(area.size.width) / unit,
            height: f64::from(area.size.height) / unit,
        }
    });
    Ok(screens.collect())
}

fn put(window: &WebviewWindow, area: Area) -> tauri::Result<()> {
    // Twice, because moving to a screen with another resolution changes the size.
    for _ in 0..2 {
        let unit = unit(window.scale_factor()?);
        let (outer, inner) = (window.outer_size()?, window.inner_size()?);
        let width = area.width - f64::from(outer.width.saturating_sub(inner.width)) / unit;
        let height = area.height - f64::from(outer.height.saturating_sub(inner.height)) / unit;
        if cfg!(target_os = "macos") {
            window.set_position(LogicalPosition::new(area.x, area.y))?;
            window.set_size(LogicalSize::new(width, height))?;
        } else {
            window.set_position(PhysicalPosition::new(area.x, area.y))?;
            window.set_size(PhysicalSize::new(width, height))?;
        }
    }
    Ok(())
}

pub struct WindowPlace {
    file: PathBuf,
    now: Mutex<Option<Place>>,
}

impl WindowPlace {
    /// A file that is missing or damaged only means that the window opens where the system puts it.
    pub fn new(file: PathBuf) -> Self {
        let place = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Self { file, now: Mutex::new(place) }
    }

    fn lock(&self) -> MutexGuard<'_, Option<Place>> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether `restore` has something to do. The window should be hidden until then.
    pub fn is_known(&self) -> bool {
        self.lock().is_some()
    }

    pub fn restore(&self, window: &WebviewWindow) -> tauri::Result<()> {
        // Not in one line, because moving the window calls `track`, which needs the lock.
        let place = *self.lock();
        let Some(Place { area, maximized }) = place else { return Ok(()) };
        // The screen may be gone.
        if is_reachable(area, &screens(window)?) {
            put(window, area)?;
        }
        if maximized { window.maximize() } else { Ok(()) }
    }

    /// Call this whenever the window has moved or changed its size.
    pub fn track(&self, window: &Window) {
        let mut now = self.lock();
        if let Ok(Some(place)) = place_of(window, *now) {
            *now = Some(place);
        }
    }

    /// Call this when the app ends.
    pub fn save(&self) {
        let Some(place) = *self.lock() else { return };
        let written = serde_json::to_vec(&place).map_err(Into::into).and_then(|it| fs::write(&self.file, it));
        if let Err(error) = written {
            eprintln!("The place of the window could not be saved: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn area(x: f64, y: f64, width: f64, height: f64) -> Area {
        Area { x, y, width, height }
    }

    #[test]
    fn a_window_comes_back_only_where_the_user_can_reach_it() {
        let main = area(0.0, 0.0, 1920.0, 1040.0);
        let left = area(-1280.0, 200.0, 1280.0, 984.0);
        let size = |x, y| area(x, y, 1000.0, 700.0);
        for (window, screens, expected) in [
            (size(100.0, 100.0), &[main][..], true),
            // Windows has an invisible frame that reaches a little over the edge.
            (size(-7.0, 0.0), &[main], true),
            (size(1800.0, 100.0), &[main], true),
            (size(1900.0, 100.0), &[main], false),
            // On a second screen, and after that is gone.
            (size(-1200.0, 300.0), &[main, left], true),
            (size(-1200.0, 300.0), &[main], false),
            // The title bar is above or below the screen.
            (size(100.0, -30.0), &[main], false),
            (size(100.0, 1030.0), &[main], false),
            (size(100.0, 100.0), &[], false),
        ] {
            assert_eq!(is_reachable(window, screens), expected, "{window:?}");
        }
    }

    #[test]
    fn the_place_is_kept_in_a_file_and_a_damaged_one_does_no_harm() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("window.json");
        let place = Place { area: area(1.5, -2.0, 800.0, 600.0), maximized: true };
        let before = WindowPlace::new(file.clone());
        assert!(!before.is_known());
        before.save();
        assert!(!file.exists());
        *before.lock() = Some(place);
        before.save();
        assert_eq!(*WindowPlace::new(file.clone()).lock(), Some(place));
        fs::write(&file, "{\"x\":1").unwrap();
        assert!(!WindowPlace::new(file).is_known());
    }
}
