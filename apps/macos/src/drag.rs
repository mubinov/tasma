//! The drag cursor of the web view. The class that wry makes answers "copy" to
//! `draggingUpdated:` where `WKWebView` answers "none", so macOS shows the copy
//! badge over the whole window and sends every drop to the page. The class is
//! given the method of `WKWebView` instead, which answers what the page accepts.

use std::ptr;

use objc2::rc::Retained;
use objc2::runtime::AnyClass;
use objc2::{ClassType as _, ffi, msg_send, sel};
use objc2_web_kit::WKWebView;
use tauri::{Runtime, WebviewWindow};

use crate::log;

/// Makes `class` answer `draggingUpdated:` with the method of `webkit`, one of
/// its superclasses. The method of `webkit` does not change.
fn restore(class: &AnyClass, webkit: &AnyClass) -> Result<(), String> {
    let selector = sel!(draggingUpdated:);
    let method = webkit.instance_method(selector).ok_or_else(|| {
        format!(
            "{} has no draggingUpdated:",
            webkit.name().to_string_lossy()
        )
    })?;

    // Safety: the class is registered, and the implementation and its type
    // encoding are those of the same selector on a superclass of `class`.
    unsafe {
        ffi::class_replaceMethod(
            ptr::from_ref(class).cast_mut(),
            selector,
            method.implementation(),
            ffi::method_getTypeEncoding(method),
        );
    }

    Ok(())
}

fn restore_in(webview: Option<Retained<WKWebView>>) -> Result<(), String> {
    let webview = webview.ok_or_else(|| "no web view".to_string())?;
    // Safety: `class` takes no argument. It answers the class that wry made,
    // where the run-time class can be a subclass that KVO made and can remove.
    let class: &'static AnyClass = unsafe { msg_send![&webview, class] };

    restore(class, WKWebView::class())
}

fn stays_copy(cause: &str) {
    let file = log::open(std::env::home_dir().as_deref()).ok();
    log::note(
        file.as_ref(),
        &format!("the drag cursor stays copy: {cause}"),
    );
}

/// Gives the web view of the window the drag answer of `WKWebView`. Called on
/// the main thread, where the closure runs before this returns. A failure keeps
/// the answer of wry and writes one line to the log.
pub(crate) fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let installed = window.with_webview(|webview| {
        // Safety: on the main thread, `inner` gives the live `WKWebView` of the
        // window, or null.
        let webview = unsafe { Retained::retain(webview.inner().cast::<WKWebView>()) };

        if let Err(cause) = restore_in(webview) {
            stays_copy(&cause);
        }
    });

    if let Err(error) = installed {
        stays_copy(&log::quoted(&error.to_string()));
    }
}

#[cfg(test)]
mod tests {
    use objc2::define_class;
    use objc2::runtime::{AnyObject, NSObject};
    use tauri::test::mock_app;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    use super::*;

    const NONE: usize = 0;
    const COPY: usize = 1;

    /// The answer of a new instance of `class` to `draggingUpdated:`.
    fn answer(class: &AnyClass) -> usize {
        // Safety: `new` takes no argument, and each sample class answers
        // `draggingUpdated:` with an `NSUInteger`.
        unsafe {
            let view: Retained<AnyObject> = msg_send![class, new];
            msg_send![&view, draggingUpdated: ptr::null_mut::<AnyObject>()]
        }
    }

    #[test]
    fn the_web_view_has_dragging_updated() {
        assert!(
            WKWebView::class()
                .instance_method(sel!(draggingUpdated:))
                .is_some()
        );
    }

    define_class!(
        // Safety: `NSObject` has no subclassing requirement, and the class has
        // no `Drop`.
        #[unsafe(super(NSObject))]
        #[name = "TasmaSampleDragWebKit"]
        struct SampleDragWebKit;

        impl SampleDragWebKit {
            #[unsafe(method(draggingUpdated:))]
            fn dragging_updated(&self, _info: *mut AnyObject) -> usize {
                NONE
            }
        }
    );

    define_class!(
        // Safety: as above.
        #[unsafe(super(SampleDragWebKit, NSObject))]
        #[name = "TasmaSampleDragWry"]
        struct SampleDragWry;

        impl SampleDragWry {
            #[unsafe(method(draggingUpdated:))]
            fn dragging_updated(&self, _info: *mut AnyObject) -> usize {
                COPY
            }
        }
    );

    #[test]
    fn a_class_with_its_own_answer_takes_the_answer_of_webkit() {
        assert_eq!(answer(SampleDragWry::class()), COPY);

        restore(SampleDragWry::class(), SampleDragWebKit::class()).unwrap();

        assert_eq!(answer(SampleDragWry::class()), NONE);
        assert_eq!(answer(SampleDragWebKit::class()), NONE);
    }

    define_class!(
        // Safety: as above.
        #[unsafe(super(NSObject))]
        #[name = "TasmaSampleInheritedWebKit"]
        struct SampleInheritedWebKit;

        impl SampleInheritedWebKit {
            #[unsafe(method(draggingUpdated:))]
            fn dragging_updated(&self, _info: *mut AnyObject) -> usize {
                NONE
            }
        }
    );

    define_class!(
        // Safety: as above.
        #[unsafe(super(SampleInheritedWebKit, NSObject))]
        #[name = "TasmaSampleInheritedWry"]
        struct SampleInheritedWry;
    );

    #[test]
    fn a_class_that_inherits_the_answer_keeps_it() {
        restore(SampleInheritedWry::class(), SampleInheritedWebKit::class()).unwrap();

        assert_eq!(answer(SampleInheritedWry::class()), NONE);
        assert_eq!(answer(SampleInheritedWebKit::class()), NONE);
    }

    define_class!(
        // Safety: as above.
        #[unsafe(super(NSObject))]
        #[name = "TasmaSampleSilentWebKit"]
        struct SampleSilentWebKit;
    );

    define_class!(
        // Safety: as above.
        #[unsafe(super(SampleSilentWebKit, NSObject))]
        #[name = "TasmaSampleSilentWry"]
        struct SampleSilentWry;

        impl SampleSilentWry {
            #[unsafe(method(draggingUpdated:))]
            fn dragging_updated(&self, _info: *mut AnyObject) -> usize {
                COPY
            }
        }
    );

    #[test]
    fn a_webkit_with_no_answer_leaves_the_class_alone() {
        assert_eq!(
            restore(SampleSilentWry::class(), SampleSilentWebKit::class()),
            Err("TasmaSampleSilentWebKit has no draggingUpdated:".to_string())
        );
        assert_eq!(answer(SampleSilentWry::class()), COPY);
    }

    #[test]
    fn a_null_web_view_is_left_alone() {
        assert_eq!(restore_in(None), Err("no web view".to_string()));
    }

    #[test]
    fn install_is_a_no_op_on_the_mock_runtime() {
        let app = mock_app();
        let window = WebviewWindowBuilder::new(&app, crate::WINDOW, WebviewUrl::default())
            .build()
            .unwrap();

        install(&window);
    }
}
