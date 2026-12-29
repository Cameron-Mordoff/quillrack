//! Lets the app hold back when macOS wants it to quit: from the Dock, at logout or from a script.
//! Tauri has no event for that, and would end at once.

use std::{mem, sync::OnceLock};

use objc2::{
    class, ffi, msg_send,
    runtime::{AnyClass, AnyObject, Imp, Sel},
    sel,
};

type MayQuit = Box<dyn Fn() -> bool + Send + Sync>;
static MAY_QUIT: OnceLock<MayQuit> = OnceLock::new();

/// Returns NSTerminateCancel (0) or NSTerminateNow (1).
extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> usize {
    MAY_QUIT.get().is_none_or(|may_quit| may_quit()).into()
}

/// `may_quit` returns false to stay open. It must not wait for the user, because macOS waits for it.
/// Call this once, on the main thread, after Tauri has started. Returns false if it did not work.
pub fn ask_before_quitting(may_quit: impl Fn() -> bool + Send + Sync + 'static) -> bool {
    if MAY_QUIT.set(Box::new(may_quit)).is_err() {
        return false;
    }
    // SAFETY: These are documented methods of NSApplication, called on the main thread. The new method
    // has the signature that its type string says: it returns NSUInteger (Q) and takes an object (@).
    unsafe {
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![app, delegate];
        let Some(class) = delegate.as_ref().map(AnyObject::class) else { return false };
        let method = mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize, Imp>(
            should_terminate,
        );
        let name = sel!(applicationShouldTerminate:);
        let class = std::ptr::from_ref::<AnyClass>(class).cast_mut();
        let added = ffi::class_addMethod(class, name, method, c"Q@:@".as_ptr()).as_bool();
        // NSApplication may remember which methods its delegate has, so set the delegate again.
        let _: () = msg_send![app, setDelegate: delegate];
        added
    }
}
