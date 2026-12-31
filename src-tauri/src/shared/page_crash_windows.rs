//! Notices when the web page behind the window stops working. Tauri has an event for that on macOS,
//! but not on Windows.

use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, ICoreWebView2Controller,
    },
    ProcessFailedEventHandler,
};

pub enum Crash {
    /// Loading the page again is enough.
    Page,
    /// All of WebView2 is gone. The window stays empty until the app starts again.
    Browser,
}

/// Call this once, on the main thread. `crashed` runs there too.
pub fn watch(
    controller: &ICoreWebView2Controller,
    crashed: impl Fn(Crash) + 'static,
) -> windows::core::Result<()> {
    let handler = ProcessFailedEventHandler::create(Box::new(move |_, event| {
        let Some(event) = event else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        // SAFETY: WebView2 hands over a valid event, and `kind` outlives the call.
        unsafe { event.ProcessFailedKind(&raw mut kind)? };
        // WebView2 replaces its other processes by itself.
        match kind {
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => crashed(Crash::Page),
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => crashed(Crash::Browser),
            _ => {}
        }
        Ok(())
    }));
    // SAFETY: The controller is valid, and WebView2 keeps the handler alive. The token would only be
    // needed to remove the handler, which stays for as long as the window.
    unsafe { controller.CoreWebView2()?.add_ProcessFailed(&handler, &mut 0) }
}
