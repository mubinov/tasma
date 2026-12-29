//! `POST /app/files/open`, which opens a file in the app that the link
//! settings choose and a folder in Finder, `POST /app/files/reveal`, which
//! selects a file or a folder in Finder, and `POST /app/files/browse`, which
//! opens an HTML page in the browser. No route runs a file or an app bundle.

use std::ffi::CString;
use std::fs::Metadata;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::mpsc;

use objc2::rc::{Retained, autoreleasepool};
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{
    NSArray, NSBundle, NSDirectoryEnumerationOptions, NSFileManager, NSNumber, NSURL,
    NSURLIsAliasFileKey, NSURLIsPackageKey, NSURLResourceKey,
};
use percent_encoding::percent_encode;
use serde_json::Value;
use tauri::http::{Method, Response, StatusCode};
use tauri::{AppHandle, Runtime, Url};

use crate::apps::{self, App};
use crate::browsers::{self, Browser};
use crate::editors::{self, Selected};
use crate::external;
use crate::links::{self, Settings};
use crate::log;
use crate::update::plain;

/// The routes under `/app`. Held to `OPEN_FILE_ROUTE`, `REVEAL_FILE_ROUTE` and
/// `BROWSE_FILE_ROUTE` in `apps/web` by a repo test.
pub(crate) const OPEN_PATH: &str = "/files/open";
pub(crate) const REVEAL_PATH: &str = "/files/reveal";
pub(crate) const BROWSE_PATH: &str = "/files/browse";

const PREFIX: &str = "/files";

const NOT_OPENED: &str = "a file could not be opened";
const NO_ANSWER: &str = "the open gave no answer";

/// Extensions of files that the default app of their type runs, installs or
/// forwards to a target.
const RUNS_EXTENSIONS: [&str; 28] = [
    "app",
    "command",
    "fileloc",
    "inetloc",
    "jar",
    "jnlp",
    "mobileconfig",
    "mpkg",
    "pkg",
    "prefpane",
    "terminal",
    "tool",
    "webloc",
    "workflow",
    // Windows, for Wine, CrossOver, Parallels and similar apps.
    "bat",
    "cmd",
    "com",
    "exe",
    "lnk",
    "msi",
    "ps1",
    "scr",
    "vbs",
    // Projects whose app can run project code when it opens them: game
    // engines, RStudio and MATLAB.
    "godot",
    "unity",
    "uproject",
    "rproj",
    "prj",
];

/// Apps that run, install or forward the file they open. Finder opens the
/// target of a location file. Some terminals are also in the list of browsers:
/// they declare the `https` scheme.
pub(crate) const RUNNER_APPS: [&str; 16] = [
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "dev.warp.Warp-Stable",
    "com.mitchellh.ghostty",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "com.github.wez.wezterm",
    "co.zeit.hyper",
    "org.python.PythonLauncher",
    "com.apple.JavaLauncher",
    "com.codeweavers.CrossOver",
    "com.apple.installer",
    "com.apple.AutomatorInstaller",
    "com.apple.Automator",
    "com.apple.systempreferences",
    "com.apple.finder",
];

/// The real path of the Finder of macOS. An app in an Applications folder can
/// declare the bundle id of Finder, so the path tells them apart.
const FINDER: &str = "/System/Library/CoreServices/Finder.app";

const PAGE_EXTENSIONS: [&str; 2] = ["html", "htm"];

/// The most entries of a folder that are read to choose the one to select. A full
/// listing of a large folder takes seconds.
const ENTRIES_READ: usize = 1_000;

#[derive(Debug, PartialEq, Eq)]
enum Request {
    Open(PathBuf, Option<u64>),
    Reveal(PathBuf),
    /// With `true`, a page in a git repository does not open.
    Browse(PathBuf, bool),
}

/// What the route read about a resolved path.
#[derive(Clone, Copy, Debug)]
struct File {
    regular: bool,
    /// Whether it is a folder and not a package. The default app does not tell
    /// them apart: an extended attribute of a package can name Finder.
    folder: bool,
    mode: u32,
    alias: bool,
    /// Whether no other account can replace the path between the checks and
    /// the open, or write in it when it is a folder. An account that can write
    /// in a folder can make it an app bundle.
    guarded: bool,
    /// Whether no other account can write in the file or the folder itself.
    closed: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Action {
    /// Opens the link in the app: the selected editor, the default app or a
    /// browser.
    Open(Url, App),
    /// Shows the content of a folder in Finder, by a selection of an entry in
    /// it. Finder starts a bundle that it gets to open, and a folder can
    /// become one after the checks. A selection starts nothing.
    ShowContent,
    Reveal,
    /// Opens nothing and answers 409.
    Refuse,
}

pub(crate) fn handles(path: &str) -> bool {
    path.strip_prefix(PREFIX)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The request, or the status that refuses it.
fn read(method: &Method, path: &str, body: &[u8]) -> Result<Request, StatusCode> {
    if ![OPEN_PATH, REVEAL_PATH, BROWSE_PATH].contains(&path) {
        return Err(StatusCode::NOT_FOUND);
    }

    if *method != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }

    let Ok(Value::Object(fields)) = serde_json::from_slice(body) else {
        return Err(StatusCode::BAD_REQUEST);
    };
    let Some(Value::String(file)) = fields.get("path") else {
        return Err(StatusCode::BAD_REQUEST);
    };

    let file = PathBuf::from(file);
    if !file.is_absolute() {
        return Err(StatusCode::BAD_REQUEST);
    }

    Ok(match path {
        OPEN_PATH => Request::Open(file, fields.get("line").map(line).transpose()?),
        BROWSE_PATH => {
            let outside_repository = fields.get("outsideRepository") == Some(&Value::Bool(true));
            Request::Browse(file, outside_repository)
        }
        _ => Request::Reveal(file),
    })
}

fn line(value: &Value) -> Result<u64, StatusCode> {
    value
        .as_u64()
        .filter(|line| *line >= 1)
        .ok_or(StatusCode::BAD_REQUEST)
}

/// Whether the default app of a file can run it, from its resolved path, its
/// mode and the bundle id of its default app.
fn may_run(path: &str, mode: u32, default_app: &str) -> bool {
    let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    let name = name.to_lowercase();

    mode & 0o111 != 0
        || name
            .rsplit_once('.')
            .is_some_and(|(_, extension)| RUNS_EXTENSIONS.contains(&extension))
        // Xcode runs the manifest of a Swift package it opens.
        || name == "package.swift"
        || (name.starts_with("package@swift-") && name.ends_with(".swift"))
        || RUNNER_APPS.contains(&default_app)
}

/// What the open route does with a resolved path. `default_app` gives the
/// default app of the file or the folder, or `None` when it has none in macOS
/// or in an Applications folder.
fn action(
    resolved: &Path,
    file: File,
    line: Option<u64>,
    editor: Option<&Selected>,
    default_app: impl FnOnce() -> Option<App>,
) -> Action {
    if file.folder {
        return match default_app() {
            Some(app) if file.guarded && app.path == Path::new(FINDER) => Action::ShowContent,
            _ => Action::Reveal,
        };
    }

    // An editor can read a path that breaks the editor path rule as another
    // path, and opens a `.code-workspace` file as a workspace.
    let path = match resolved.to_str() {
        Some(path)
            if file.regular && !file.alias && file.guarded && external::is_editor_path(path) =>
        {
            path
        }
        _ => return Action::Reveal,
    };

    if let Some(editor) = editor {
        return editor.link(path, line).map_or(Action::Reveal, |link| {
            Action::Open(link, editor.app.clone())
        });
    }

    match default_app() {
        Some(app) if !may_run(path, file.mode, &app.id) => {
            Url::from_file_path(path).map_or(Action::Reveal, |link| Action::Open(link, app))
        }
        _ => Action::Reveal,
    }
}

/// Whether a folder above the resolved path has an entry `.git`: a folder in a
/// clone, and a file in a worktree or a submodule.
fn in_repository(resolved: &Path) -> bool {
    resolved
        .ancestors()
        .skip(1)
        .any(|folder| std::fs::symlink_metadata(folder.join(".git")).is_ok())
}

/// The file URL of a page, as a link for `external::open_in`. It encodes the
/// characters that `Url::from_file_path` keeps and `NSURL::URLWithString` does
/// not accept, for example `[`: for one of these, macOS encodes the full link a
/// second time.
fn page_link(resolved: &Path) -> Url {
    let path = percent_encode(resolved.as_os_str().as_bytes(), external::FILE_PATH);

    Url::parse(&format!("file://{path}")).expect("an encoded absolute path is a URL")
}

/// The browser that a page opens in: that of the settings, or else the macOS
/// default browser, and never an app that runs files. `installed_at` gives the
/// path of the app with a bundle id, or `None` when it is not in macOS or in an
/// Applications folder.
fn browser(
    link: &Url,
    settings: &Settings,
    installed: &[Browser],
    installed_at: impl Fn(&str) -> Option<PathBuf>,
) -> Option<App> {
    let app = |browser: &Browser| {
        if RUNNER_APPS.contains(&browser.id.as_str()) {
            return None;
        }

        installed_at(&browser.id)
            .filter(|path| !apps::opens_executables(path))
            .map(|path| App {
                id: browser.id.clone(),
                path,
            })
    };

    browsers::choose(link, settings, installed)
        .and_then(app)
        .or_else(|| {
            installed
                .iter()
                .find(|browser| browser.default)
                .and_then(app)
        })
}

/// What the browse route does with a resolved path. `browser` gives the browser
/// for the link of the page.
fn browse(
    resolved: &Path,
    file: File,
    outside_repository: bool,
    browser: impl FnOnce(&Url) -> Option<App>,
) -> Action {
    let is_page = resolved.extension().is_some_and(|extension| {
        PAGE_EXTENSIONS
            .iter()
            .any(|page| extension.eq_ignore_ascii_case(page))
    });
    let opens = file.regular
        && !file.alias
        && file.guarded
        && file.closed
        && is_page
        && !(outside_repository && in_repository(resolved));
    let link = page_link(resolved);

    match opens.then(|| browser(&link)).flatten() {
        Some(app) => Action::Open(link, app),
        None if outside_repository => Action::Refuse,
        None => Action::Reveal,
    }
}

/// The resolved path and what it is, or `None` when it cannot be resolved.
fn resolve(path: &Path) -> Option<(PathBuf, Metadata)> {
    let resolved = std::fs::canonicalize(path).ok()?;
    let stats = std::fs::metadata(&resolved).ok()?;

    Some((resolved, stats))
}

/// The file URL of a resolved path, from its bytes, which need not be UTF-8.
fn file_url(path: &Path, folder: bool) -> Retained<NSURL> {
    let bytes =
        CString::new(path.as_os_str().as_bytes()).expect("a resolved path holds no NUL byte");

    // Safety: `bytes` ends in NUL and outlives the call.
    unsafe {
        NSURL::fileURLWithFileSystemRepresentation_isDirectory_relativeToURL(
            NonNull::from(bytes.as_c_str()).cast(),
            folder,
            None,
        )
    }
}

/// Whether the file is a Finder alias. A read that fails counts as one.
fn is_alias(target: &NSURL) -> bool {
    // Safety: the key is a constant of Foundation.
    is_set(target, unsafe { NSURLIsAliasFileKey })
}

/// Whether Finder shows the folder as one file, for example an app bundle. A
/// read that fails counts as one.
fn is_package(target: &NSURL) -> bool {
    // Safety: the key is a constant of Foundation.
    is_set(target, unsafe { NSURLIsPackageKey })
}

/// The yes or no value of `key` for the file. A read that fails counts as yes.
fn is_set(target: &NSURL, key: &NSURLResourceKey) -> bool {
    let mut value = None;
    // Safety: the value is read as an `NSNumber` only after a check.
    let read = unsafe { target.getResourceValue_forKey_error(&mut value, key) };

    read.ok()
        .and(value)
        .and_then(|value| value.downcast::<NSNumber>().ok())
        .is_none_or(|value| value.boolValue())
}

/// The visible entry of a folder to select, or `None` when it has none or
/// cannot be read.
fn first_entry(folder: &NSURL) -> Option<Retained<NSURL>> {
    let entries = NSFileManager::defaultManager()
        .enumeratorAtURL_includingPropertiesForKeys_options_errorHandler(
            folder,
            None,
            NSDirectoryEnumerationOptions::SkipsHiddenFiles
                | NSDirectoryEnumerationOptions::SkipsSubdirectoryDescendants,
            None,
        )?;

    first_of(std::iter::from_fn(|| entries.nextObject()))
}

/// The first by name of the entries that are read. A file goes before a folder:
/// the column view of Finder goes into a folder that is selected.
fn first_of(entries: impl Iterator<Item = Retained<NSURL>>) -> Option<Retained<NSURL>> {
    entries.take(ENTRIES_READ).min_by_key(|entry| {
        let name = entry.lastPathComponent().map(|name| name.to_string());
        (entry.hasDirectoryPath(), name)
    })
}

/// The default app of a file or a folder, when it is installed in macOS or in
/// an Applications folder.
fn default_app(target: &NSURL) -> Option<App> {
    let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(target)?;
    let path = apps::installed_at(&app)?;
    let id = NSBundle::bundleWithURL(&app).and_then(|bundle| browsers::bundle_id(&bundle))?;

    Some(App { id, path })
}

/// The log line of a file that `app` did not open.
fn not_opened(resolved: &Path, app: &App, cause: &str) -> String {
    format!(
        "{NOT_OPENED} in {}: {}: {}",
        log::quoted(&app.id),
        log::quoted(&resolved.to_string_lossy()),
        log::quoted(cause)
    )
}

/// What the route reads about the resolved path of `target`.
fn file_at(resolved: &Path, stats: &Metadata, target: &NSURL) -> File {
    // Safety: `getuid` reads the calling process and changes nothing.
    let me = unsafe { libc::getuid() };
    let folder = stats.is_dir();
    let closed = external::closed(stats.uid(), stats.gid(), stats.mode(), me);

    File {
        regular: stats.is_file(),
        folder: folder && !is_package(target),
        mode: stats.mode(),
        alias: is_alias(target),
        guarded: external::is_guarded(resolved, me) && (!folder || closed),
        closed,
    }
}

/// The status of a request, or the log line of an open that failed. `reveal`
/// selects the file or the folder in Finder, and `open` opens a link in an
/// app.
fn run(
    request: Request,
    settings: &Settings,
    reveal: impl FnOnce(&NSURL),
    open: impl FnOnce(&Url, &App) -> Result<(), String>,
) -> Result<StatusCode, String> {
    let (Request::Open(path, _) | Request::Reveal(path) | Request::Browse(path, _)) = &request;
    let Some((resolved, stats)) = resolve(path) else {
        return Ok(StatusCode::NOT_FOUND);
    };

    // A blocking thread of the async runtime has no autorelease pool.
    autoreleasepool(|_| {
        let target = file_url(&resolved, stats.is_dir());
        let chosen = match request {
            Request::Reveal(_) => Action::Reveal,
            Request::Open(_, line) => {
                let file = file_at(&resolved, &stats, &target);
                let editor = editors::selected(&settings.file_app);

                action(&resolved, file, line, editor.as_ref(), || {
                    default_app(&target)
                })
            }
            Request::Browse(_, outside_repository) => {
                let file = file_at(&resolved, &stats, &target);

                browse(&resolved, file, outside_repository, |link| {
                    browser(link, settings, &browsers::installed(), |id| {
                        apps::with_id(id).map(|(_, path)| path)
                    })
                })
            }
        };

        match chosen {
            Action::ShowContent => {
                reveal(first_entry(&target).as_deref().unwrap_or(&target));
                Ok(StatusCode::NO_CONTENT)
            }
            Action::Reveal => {
                reveal(&target);
                Ok(StatusCode::NO_CONTENT)
            }
            Action::Refuse => Ok(StatusCode::CONFLICT),
            Action::Open(link, app) => open(&link, &app)
                .map(|()| StatusCode::NO_CONTENT)
                .map_err(|cause| not_opened(&resolved, &app, &cause)),
        }
    })
}

fn reveal(target: &NSURL) {
    NSWorkspace::sharedWorkspace().activateFileViewerSelectingURLs(&NSArray::from_slice(&[target]));
}

/// Opens `link` in the bundle at the checked path of `app`, never in an app
/// that Launch Services looks up again.
fn open(link: &Url, app: &App) -> Result<(), String> {
    let (sender, receiver) = mpsc::channel();
    external::open_in(link, &file_url(&app.path, true), move |result| {
        let _ = sender.send(result);
    });

    receiver
        .recv()
        .unwrap_or_else(|_| Err(NO_ANSWER.to_string()))
}

/// `POST /app/files/open`, `POST /app/files/reveal` and
/// `POST /app/files/browse`. The answer of an open comes once the app has the
/// file.
pub(crate) async fn serve<R: Runtime>(
    app: &AppHandle<R>,
    method: &Method,
    path: &str,
    body: &[u8],
) -> Response<Vec<u8>> {
    let request = match read(method, path, body) {
        Ok(request) => request,
        Err(status) => return plain(status),
    };
    let settings = links::settings(app);

    // Off the async runtime's workers, so a file on a volume that hangs, or an
    // editor that starts slowly, holds none.
    let answer =
        tauri::async_runtime::spawn_blocking(move || run(request, &settings, reveal, open))
            .await
            .unwrap_or(Ok(StatusCode::INTERNAL_SERVER_ERROR));

    match answer {
        Ok(status) => plain(status),
        Err(line) => {
            external::note(&line);
            plain(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::ffi::OsStr;
    use std::os::unix::fs::PermissionsExt;

    use objc2_foundation::{NSString, NSURLBookmarkCreationOptions};
    use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
    use serde_json::json;
    use tauri::Manager as _;

    use super::*;
    use crate::editors::Form;
    use crate::testing::directory;

    const LINE: Option<u64> = Some(42);
    const VIEWER: &str = "com.example.viewer";
    const EDITOR: &str = "com.example.editor";
    const BROWSER: &str = "com.example.browser";
    const DEV_BROWSER: &str = "com.example.dev-browser";
    const DEFAULT_BROWSER: &str = "com.example.default-browser";
    const SAFARI: &str = "com.apple.Safari";

    /// The group of all local accounts.
    const STAFF: u32 = 20;

    fn served(method: Method, path: &str, body: &[u8]) -> StatusCode {
        let app = tauri::test::mock_app();
        app.manage(links::Links::default());

        tauri::async_runtime::block_on(serve(app.handle(), &method, path, body)).status()
    }

    fn body(path: &str) -> Vec<u8> {
        json!({ "path": path }).to_string().into_bytes()
    }

    const fn regular(mode: u32) -> File {
        File {
            regular: true,
            folder: false,
            mode,
            alias: false,
            guarded: true,
            closed: true,
        }
    }

    const FOLDER: File = File {
        regular: false,
        folder: true,
        ..regular(0o755)
    };

    const PIPE: File = File {
        regular: false,
        ..regular(0o644)
    };

    const ALIAS: File = File {
        alias: true,
        ..regular(0o644)
    };

    const UNGUARDED: File = File {
        guarded: false,
        ..regular(0o644)
    };

    fn app(id: &str) -> App {
        App {
            id: id.to_string(),
            path: PathBuf::from("/Applications/Example.app"),
        }
    }

    fn finder() -> App {
        App {
            id: "com.apple.finder".to_string(),
            path: PathBuf::from("/System/Library/CoreServices/Finder.app"),
        }
    }

    fn editor(form: Option<Form>) -> Selected {
        Selected {
            app: app(EDITOR),
            form,
        }
    }

    fn vscode() -> Selected {
        editor(Some(Form::File("vscode")))
    }

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    /// The action for `path`, with a default app that is `VIEWER`.
    fn decided(path: &str, file: File, editor: Option<&Selected>) -> Action {
        action(Path::new(path), file, LINE, editor, || Some(app(VIEWER)))
    }

    /// What `run` handed to macOS.
    #[derive(Debug, PartialEq, Eq)]
    enum Handed {
        Shown(String),
        Opened(Url, App),
    }

    /// The answer of `run` with an open that answers `result`, and what it
    /// handed to macOS.
    fn ran(
        request: Request,
        file_app: &str,
        result: Result<(), String>,
    ) -> (Result<StatusCode, String>, Option<Handed>) {
        let settings = Settings {
            file_app: file_app.to_string(),
            ..Settings::default()
        };

        ran_with(request, &settings, result)
    }

    fn ran_with(
        request: Request,
        settings: &Settings,
        result: Result<(), String>,
    ) -> (Result<StatusCode, String>, Option<Handed>) {
        let handed = RefCell::new(None);
        let answer = run(
            request,
            settings,
            |target| {
                let path = target.path().unwrap().to_string();
                handed.replace(Some(Handed::Shown(path)));
            },
            |link, app| {
                handed.replace(Some(Handed::Opened(link.clone(), app.clone())));
                result
            },
        );

        (answer, handed.into_inner())
    }

    /// The default app of `path` as `action` gets it.
    fn default_app_of(path: &Path) -> App {
        autoreleasepool(|_| default_app(&file_url(path, false)))
            .expect("the file has a default app")
    }

    fn real(path: &Path) -> String {
        std::fs::canonicalize(path)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string()
    }

    fn write(path: &Path, mode: u32) {
        std::fs::write(path, "").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    /// Names Finder as the app that opens `path`, in the attribute that "Always
    /// Open With" of Finder writes.
    fn open_with_finder(path: &Path) {
        let app = plist::Dictionary::from_iter([
            ("version", plist::Value::from(0)),
            ("bundleidentifier", plist::Value::from("com.apple.finder")),
            ("path", plist::Value::from(FINDER)),
        ]);
        let mut value = Vec::new();
        plist::Value::from(app)
            .to_writer_binary(&mut value)
            .unwrap();
        let path = CString::new(path.as_os_str().as_bytes()).unwrap();

        // Safety: both names end in NUL, and `value` outlives the call.
        let set = unsafe {
            libc::setxattr(
                path.as_ptr(),
                c"com.apple.LaunchServices.OpenWith".as_ptr(),
                value.as_ptr().cast(),
                value.len(),
                0,
                0,
            )
        };
        assert_eq!(set, 0, "{}", std::io::Error::last_os_error());
    }

    /// A Finder alias at `alias` to `target`.
    fn make_alias(target: &Path, alias: &Path) {
        let target = NSURL::fileURLWithPath(&NSString::from_str(target.to_str().unwrap()));
        let alias = NSURL::fileURLWithPath(&NSString::from_str(alias.to_str().unwrap()));
        let data = target
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::SuitableForBookmarkFile,
                None,
                None,
            )
            .unwrap();

        NSURL::writeBookmarkData_toURL_options_error(&data, &alias, 0).unwrap();
    }

    #[test]
    fn the_files_routes_are_a_whole_segment() {
        assert!(handles("/files"));
        assert!(handles("/files/open"));
        assert!(!handles("/filesx"));
        assert!(!handles("/editors"));
    }

    #[test]
    fn another_path_under_the_routes_is_not_found() {
        for path in [
            "/files",
            "/files/x",
            "/files/open/x",
            "/files/reveal/",
            "/files/browse/x",
        ] {
            assert_eq!(
                served(Method::POST, path, &body("/x/a.ts")),
                StatusCode::NOT_FOUND,
                "{path}"
            );
        }
    }

    #[test]
    fn a_method_other_than_post_is_not_allowed() {
        for path in [OPEN_PATH, REVEAL_PATH, BROWSE_PATH] {
            for method in [Method::GET, Method::PUT, Method::DELETE] {
                assert_eq!(
                    served(method.clone(), path, &body("/x/a.ts")),
                    StatusCode::METHOD_NOT_ALLOWED,
                    "{method} {path}"
                );
            }
        }
    }

    #[test]
    fn a_body_that_names_no_absolute_path_is_a_bad_request() {
        for path in [OPEN_PATH, REVEAL_PATH, BROWSE_PATH] {
            for sent in [
                "{path".to_string(),
                String::new(),
                "[]".to_string(),
                "null".to_string(),
                json!(["/x/a.ts"]).to_string(),
                json!({}).to_string(),
                json!({ "path": 7 }).to_string(),
                json!({ "path": null }).to_string(),
                json!({ "path": "a.ts" }).to_string(),
                json!({ "path": "./a.ts" }).to_string(),
                json!({ "path": "~/a.ts" }).to_string(),
                json!({ "path": "" }).to_string(),
            ] {
                assert_eq!(
                    served(Method::POST, path, sent.as_bytes()),
                    StatusCode::BAD_REQUEST,
                    "{path} {sent}"
                );
            }
        }
    }

    #[test]
    fn an_open_with_a_line_that_is_no_positive_integer_is_a_bad_request() {
        for line in [json!(0), json!(-1), json!(1.5), json!("42"), Value::Null] {
            let sent = json!({ "path": "/x/a.ts", "line": line }).to_string();

            assert_eq!(
                served(Method::POST, OPEN_PATH, sent.as_bytes()),
                StatusCode::BAD_REQUEST,
                "{line}"
            );
        }
    }

    #[test]
    fn a_request_reads_its_path_and_the_line_of_an_open() {
        let sent = json!({ "path": "/x/a.ts", "line": 42, "other": true }).to_string();

        assert_eq!(
            read(&Method::POST, OPEN_PATH, sent.as_bytes()),
            Ok(Request::Open(PathBuf::from("/x/a.ts"), LINE))
        );
        assert_eq!(
            read(&Method::POST, OPEN_PATH, &body("/x/a.ts")),
            Ok(Request::Open(PathBuf::from("/x/a.ts"), None))
        );
        assert_eq!(
            read(&Method::POST, REVEAL_PATH, sent.as_bytes()),
            Ok(Request::Reveal(PathBuf::from("/x/a.ts")))
        );
    }

    #[test]
    fn a_browse_reads_its_path_and_the_repository_rule_only_for_true() {
        for (rule, outside_repository) in [
            (json!(true), true),
            (json!(false), false),
            (json!("true"), false),
            (json!(1), false),
            (Value::Null, false),
        ] {
            let sent = json!({ "path": "/x/page.html", "line": 0, "outsideRepository": rule });

            assert_eq!(
                read(&Method::POST, BROWSE_PATH, sent.to_string().as_bytes()),
                Ok(Request::Browse(
                    PathBuf::from("/x/page.html"),
                    outside_repository
                )),
                "{rule}"
            );
        }
        assert_eq!(
            read(&Method::POST, BROWSE_PATH, &body("/x/page.html")),
            Ok(Request::Browse(PathBuf::from("/x/page.html"), false))
        );
    }

    #[test]
    fn a_path_that_cannot_be_resolved_is_not_found() {
        let directory = directory("files-not-found");
        std::os::unix::fs::symlink(directory.join("missing"), directory.join("broken")).unwrap();
        std::fs::write(directory.join("a.ts"), "").unwrap();

        for path in [
            directory.join("missing.ts"),
            directory.join("broken"),
            directory.join("a.ts/b.ts"),
        ] {
            for route in [OPEN_PATH, REVEAL_PATH, BROWSE_PATH] {
                assert_eq!(
                    served(Method::POST, route, &body(path.to_str().unwrap())),
                    StatusCode::NOT_FOUND,
                    "{route} {}",
                    path.display()
                );
            }
        }
    }

    #[test]
    fn a_reveal_shows_the_resolved_path_in_finder() {
        let directory = directory("files-reveal");
        std::fs::create_dir(directory.join("proj")).unwrap();
        std::fs::write(directory.join("proj/run.command"), "").unwrap();
        std::os::unix::fs::symlink(directory.join("proj"), directory.join("linked")).unwrap();

        for (sent, shown) in [
            ("linked/run.command", "proj/run.command"),
            ("linked", "proj"),
        ] {
            assert_eq!(
                ran(Request::Reveal(directory.join(sent)), "", Ok(())),
                (
                    Ok(StatusCode::NO_CONTENT),
                    Some(Handed::Shown(real(&directory.join(shown))))
                ),
                "{sent}"
            );
        }
    }

    #[test]
    fn an_open_with_no_editor_opens_a_text_file_in_its_default_app() {
        let directory = directory("files-default-app");
        let notes = directory.join("notes.txt");
        write(&notes, 0o644);

        let notes = real(&notes);

        // TextEdit opens a text file on every Mac.
        assert_eq!(
            ran(Request::Open(PathBuf::from(&notes), LINE), "", Ok(())),
            (
                Ok(StatusCode::NO_CONTENT),
                Some(Handed::Opened(
                    Url::from_file_path(&notes).unwrap(),
                    default_app_of(Path::new(&notes))
                ))
            )
        );
    }

    #[test]
    fn an_open_shows_in_finder_what_could_run() {
        let directory = directory("files-could-run");
        std::fs::create_dir(directory.join("proj")).unwrap();
        write(&directory.join("run.command"), 0o644);
        write(&directory.join("tool"), 0o755);
        write(&directory.join("team.code-workspace"), 0o644);
        std::os::unix::fs::symlink(directory.join("run.command"), directory.join("notes.txt"))
            .unwrap();
        make_alias(&directory.join("proj"), &directory.join("alias"));

        for (name, shown) in [
            ("run.command", "run.command"),
            ("tool", "tool"),
            ("team.code-workspace", "team.code-workspace"),
            ("notes.txt", "run.command"),
            ("alias", "alias"),
        ] {
            for file_app in ["", "com.apple.Terminal"] {
                assert_eq!(
                    ran(Request::Open(directory.join(name), None), file_app, Ok(())),
                    (
                        Ok(StatusCode::NO_CONTENT),
                        Some(Handed::Shown(real(&directory.join(shown))))
                    ),
                    "{name} {file_app}"
                );
            }
        }
    }

    // The tests that open a folder need Finder as the default app for folders.

    #[test]
    fn an_open_of_a_folder_shows_its_content() {
        let directory = directory("files-folder");
        // `NSURL` encodes a link with a bracket and a percent escape again.
        for name in ["proj", "my proj/[slug]", "café/[id]"] {
            let folder = directory.join(name);
            std::fs::create_dir_all(folder.join("a")).unwrap();
            for file in [".env", "c.txt", "b.txt"] {
                write(&folder.join(file), 0o644);
            }
        }
        std::os::unix::fs::symlink(directory.join("proj"), directory.join("linked")).unwrap();

        // An editor that is not installed counts as none.
        for (sent, shown) in [
            ("proj", "proj/b.txt"),
            ("linked", "proj/b.txt"),
            ("my proj/[slug]", "my proj/[slug]/b.txt"),
            ("café/[id]", "café/[id]/b.txt"),
        ] {
            for file_app in ["", "com.microsoft.VSCode"] {
                assert_eq!(
                    ran(Request::Open(directory.join(sent), LINE), file_app, Ok(())),
                    (
                        Ok(StatusCode::NO_CONTENT),
                        Some(Handed::Shown(real(&directory.join(shown))))
                    ),
                    "{sent} {file_app}"
                );
            }
        }
    }

    #[test]
    fn an_open_of_a_folder_of_folders_shows_the_first_one() {
        let proj = directory("files-folder-of-folders").join("proj");
        for name in ["b", "a", "c"] {
            std::fs::create_dir_all(proj.join(name)).unwrap();
            write(&proj.join(name).join("a.txt"), 0o644);
        }

        assert_eq!(
            ran(Request::Open(proj.clone(), None), "", Ok(())),
            (
                Ok(StatusCode::NO_CONTENT),
                Some(Handed::Shown(real(&proj.join("a"))))
            )
        );
    }

    #[test]
    fn a_large_folder_is_not_read_to_its_end() {
        let entry = |n: usize| file_url(Path::new(&format!("/x/{n:04}")), false);
        // The last entry that is read is the first by name.
        let read = (1..=ENTRIES_READ).rev().map(entry);
        let entries = read.chain(std::iter::once_with(|| {
            unreachable!("an entry over the limit is read")
        }));

        assert_eq!(first_of(entries), Some(entry(1)));
    }

    #[test]
    fn an_open_of_a_folder_with_no_entry_to_show_selects_the_folder() {
        let directory = directory("files-folder-empty");
        for name in ["empty", "hidden", "unreadable"] {
            std::fs::create_dir(directory.join(name)).unwrap();
        }
        write(&directory.join("hidden/.env"), 0o644);
        write(&directory.join("unreadable/a.txt"), 0o644);
        let unreadable = directory.join("unreadable");
        std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o311)).unwrap();

        let answers = ["empty", "hidden", "unreadable"].map(|name| {
            (
                name,
                ran(Request::Open(directory.join(name), None), "", Ok(())),
            )
        });
        // Before the checks: a folder that stays unreadable fails the next run.
        std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o755)).unwrap();

        for (name, answer) in answers {
            assert_eq!(
                answer,
                (
                    Ok(StatusCode::NO_CONTENT),
                    Some(Handed::Shown(real(&directory.join(name))))
                ),
                "{name}"
            );
        }
    }

    #[test]
    fn an_open_shows_in_finder_a_folder_that_is_a_package() {
        let directory = directory("files-folder-package");
        for name in ["Demo.app", "Notes.rtfd"] {
            std::fs::create_dir(directory.join(name)).unwrap();
            write(&directory.join(name).join("a.txt"), 0o644);
        }
        open_with_finder(&directory.join("Notes.rtfd"));
        assert_eq!(default_app_of(&directory.join("Notes.rtfd")), finder());

        for name in ["Demo.app", "Notes.rtfd"] {
            assert_eq!(
                ran(Request::Open(directory.join(name), None), "", Ok(())),
                (
                    Ok(StatusCode::NO_CONTENT),
                    Some(Handed::Shown(real(&directory.join(name))))
                ),
                "{name}"
            );
        }
    }

    #[test]
    fn an_open_shows_in_finder_a_folder_that_another_account_can_write_in() {
        let directory = directory("files-folder-shared");
        let shared = directory.join("shared");
        std::fs::create_dir(&shared).unwrap();
        write(&shared.join("a.txt"), 0o644);
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o777)).unwrap();

        assert_eq!(
            ran(Request::Open(shared.clone(), None), "", Ok(())),
            (
                Ok(StatusCode::NO_CONTENT),
                Some(Handed::Shown(real(&shared)))
            )
        );
    }

    #[test]
    fn an_open_shows_in_finder_a_file_that_another_account_can_replace() {
        let directory = directory("files-unguarded");
        let shared = directory.join("shared");
        std::fs::create_dir(&shared).unwrap();
        write(&shared.join("notes.txt"), 0o644);
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o777)).unwrap();

        assert_eq!(
            ran(Request::Open(shared.join("notes.txt"), None), "", Ok(())),
            (
                Ok(StatusCode::NO_CONTENT),
                Some(Handed::Shown(real(&shared.join("notes.txt"))))
            )
        );
    }

    #[test]
    fn a_file_that_the_default_app_does_not_open_is_a_failure_with_its_line() {
        let directory = directory("files-not-opened");
        let notes = directory.join("notes.txt");
        write(&notes, 0o644);
        let notes = real(&notes);
        let cause = "the app quit".to_string();

        assert_eq!(
            ran(
                Request::Open(PathBuf::from(&notes), None),
                "",
                Err(cause.clone())
            )
            .0,
            Err(not_opened(
                Path::new(&notes),
                &default_app_of(Path::new(&notes)),
                &cause
            ))
        );
    }

    #[test]
    fn a_file_not_opened_is_one_line_with_the_app_the_path_and_the_cause() {
        assert_eq!(
            not_opened(
                Path::new("/x/a b.ts"),
                &app("com.example.editor\n"),
                "the app quit\ntasma-app: forged"
            ),
            "a file could not be opened in com.example.editor\\u000a: /x/a b.ts: \
             the app quit\\u000atasma-app: forged"
        );
    }

    #[test]
    fn the_alias_read_tells_an_alias_from_a_regular_file() {
        let directory = directory("files-alias");
        std::fs::write(directory.join("a.ts"), "").unwrap();
        make_alias(&directory.join("a.ts"), &directory.join("alias"));
        let read = |name: &str| is_alias(&file_url(&directory.join(name), false));

        assert!(read("alias"));
        assert!(!read("a.ts"));
        assert!(read("missing"), "a read that fails counts as an alias");
    }

    #[test]
    fn the_package_read_tells_a_package_from_a_folder() {
        let directory = directory("files-package");
        for name in ["Demo.app", "proj"] {
            std::fs::create_dir(directory.join(name)).unwrap();
        }
        let read = |name: &str| is_package(&file_url(&directory.join(name), true));

        assert!(read("Demo.app"));
        assert!(!read("proj"));
        assert!(read("missing"), "a read that fails counts as a package");
    }

    #[test]
    fn the_file_url_of_a_path_keeps_its_bytes() {
        let path = Path::new(OsStr::from_bytes(b"/x/a\xff b.ts"));

        assert_eq!(
            file_url(path, false).absoluteString().unwrap().to_string(),
            "file:///x/a%FF%20b.ts"
        );
        assert_eq!(
            file_url(Path::new("/x/proj"), true)
                .absoluteString()
                .unwrap()
                .to_string(),
            "file:///x/proj/"
        );
    }

    #[test]
    fn a_file_may_run_by_its_mode() {
        for mode in [0o744, 0o755, 0o701] {
            assert!(may_run("/x/notes.txt", mode, VIEWER), "{mode:o}");
        }
    }

    #[test]
    fn a_file_may_run_by_its_extension_in_any_case() {
        for extension in RUNS_EXTENSIONS {
            let lower = format!("/x/run.{extension}");
            let upper = format!("/x/RUN.{}", extension.to_uppercase());
            let kelvin = format!("/x/run.{}", extension.replace('k', "\u{212a}"));

            for path in [lower, upper, kelvin] {
                assert!(may_run(&path, 0o644, VIEWER), "{path}");
            }
        }
        assert!(may_run("/x/.command", 0o644, VIEWER));
    }

    #[test]
    fn a_swift_package_manifest_may_run() {
        for name in ["Package.swift", "package.swift", "Package@swift-5.9.swift"] {
            assert!(may_run(&format!("/x/{name}"), 0o644, VIEWER), "{name}");
        }
    }

    #[test]
    fn a_file_may_run_by_its_default_app() {
        for id in RUNNER_APPS {
            assert!(may_run("/x/notes.txt", 0o644, id), "{id}");
        }
    }

    #[test]
    fn a_project_whose_app_can_run_project_code_may_run() {
        for name in ["analysis.Rproj", "model.prj"] {
            assert!(may_run(&format!("/x/{name}"), 0o644, VIEWER), "{name}");
        }
    }

    #[test]
    fn a_text_file_with_a_viewer_does_not_run() {
        assert!(!may_run("/x/notes.txt", 0o644, VIEWER));
        assert!(!may_run("/x/Package.swift.txt", 0o644, VIEWER));
    }

    #[test]
    fn a_folder_opens_in_finder() {
        for path in ["/x/proj", "/x/notes (copy)"] {
            for editor in [None, Some(&vscode())] {
                assert_eq!(
                    action(Path::new(path), FOLDER, LINE, editor, || Some(finder())),
                    Action::ShowContent,
                    "{path} {editor:?}"
                );
            }
        }
    }

    #[test]
    fn a_folder_that_the_finder_of_macos_does_not_open_is_shown() {
        for default_app in [Some(app(VIEWER)), Some(app("com.apple.finder")), None] {
            for editor in [None, Some(&vscode())] {
                assert_eq!(
                    action(Path::new("/x/proj"), FOLDER, LINE, editor, || {
                        default_app.clone()
                    }),
                    Action::Reveal,
                    "{default_app:?} {editor:?}"
                );
            }
        }
    }

    #[test]
    fn a_folder_that_another_account_can_change_is_shown() {
        let folder = File {
            guarded: false,
            ..FOLDER
        };

        for editor in [None, Some(&vscode())] {
            assert_eq!(
                action(
                    Path::new("/x/proj"),
                    folder,
                    LINE,
                    editor,
                    || Some(finder())
                ),
                Action::Reveal,
                "{editor:?}"
            );
        }
    }

    #[test]
    fn a_pipe_an_alias_or_a_file_that_another_account_can_replace_is_shown() {
        for file in [PIPE, ALIAS, UNGUARDED] {
            for editor in [None, Some(&vscode())] {
                let decided = action(Path::new("/x/notes.txt"), file, LINE, editor, || {
                    unreachable!("the default app is not looked up")
                });

                assert_eq!(decided, Action::Reveal, "{file:?} {editor:?}");
            }
        }
    }

    #[test]
    fn a_path_that_is_not_utf8_is_shown() {
        let path = Path::new(OsStr::from_bytes(b"/x/a\xff.ts"));

        for editor in [None, Some(&vscode())] {
            assert_eq!(
                action(path, regular(0o644), LINE, editor, || Some(app(VIEWER))),
                Action::Reveal,
                "{editor:?}"
            );
        }
    }

    #[test]
    fn a_path_that_an_editor_can_read_in_another_way_is_shown() {
        for path in [
            "/x/proj:",
            "/x/a:3",
            "/x/notes (copy)",
            "/x/a.ts ",
            "/x/team.code-workspace",
            "/x/team.CODE-WORKSPACE",
        ] {
            for editor in [None, Some(&vscode())] {
                assert_eq!(
                    decided(path, regular(0o644), editor),
                    Action::Reveal,
                    "{path} {editor:?}"
                );
            }
        }
    }

    #[test]
    fn with_an_editor_each_regular_file_opens_in_it() {
        let directory = real(&directory("files-in-editor"));

        for (name, mode) in [
            ("a.ts", 0o644),
            ("run.command", 0o644),
            ("Package.swift", 0o644),
            ("tool.sh", 0o755),
        ] {
            let path = format!("{directory}/{name}");

            assert_eq!(
                decided(&path, regular(mode), Some(&vscode())),
                Action::Open(url(&format!("vscode://file{path}:42")), app(EDITOR)),
                "{name}"
            );
        }
    }

    #[test]
    fn with_no_editor_a_file_opens_in_its_default_app_unless_it_may_run() {
        assert_eq!(
            decided("/x/notes.txt", regular(0o644), None),
            Action::Open(url("file:///x/notes.txt"), app(VIEWER))
        );
        assert_eq!(
            decided("/x/run.command", regular(0o644), None),
            Action::Reveal
        );
    }

    #[test]
    fn with_no_editor_a_file_with_no_accepted_default_app_is_shown() {
        assert_eq!(
            action(
                Path::new("/x/notes.txt"),
                regular(0o644),
                LINE,
                None,
                || None
            ),
            Action::Reveal
        );
    }

    #[test]
    fn a_file_form_link_drops_the_line_when_an_entry_has_the_path_with_the_line() {
        let directory = real(&directory("files-whole-path"));
        std::fs::create_dir(format!("{directory}/a.ts:42")).unwrap();
        let path = format!("{directory}/a.ts");

        for scheme in ["zed", "vscode"] {
            assert_eq!(
                decided(
                    &path,
                    regular(0o644),
                    Some(&editor(Some(Form::File(scheme))))
                ),
                Action::Open(
                    url(&format!("{scheme}://file{directory}/a.ts")),
                    app(EDITOR)
                ),
                "{scheme}"
            );
        }
    }

    #[test]
    fn the_editor_link_is_in_the_form_of_the_editor() {
        let directory = real(&directory("files-editor-link"));
        let path = format!("{directory}/a b#c.ts");
        let encoded = utf8_percent_encode(&directory, NON_ALPHANUMERIC);

        for (form, line, link) in [
            (
                Some(Form::File("vscode")),
                LINE,
                format!("vscode://file{directory}/a%20b%23c.ts:42"),
            ),
            (
                Some(Form::Open("webstorm")),
                LINE,
                format!("webstorm://open?file={encoded}%2Fa%20b%23c%2Ets&line=42"),
            ),
            (None, LINE, format!("file://{directory}/a%20b%23c.ts")),
            (
                Some(Form::File("vscode")),
                None,
                format!("file://{directory}/a%20b%23c.ts"),
            ),
            (
                Some(Form::Open("webstorm")),
                None,
                format!("file://{directory}/a%20b%23c.ts"),
            ),
        ] {
            assert_eq!(
                action(
                    Path::new(&path),
                    regular(0o644),
                    line,
                    Some(&editor(form)),
                    || { unreachable!("the default app is not looked up") }
                ),
                Action::Open(url(&link), app(EDITOR)),
                "{form:?} {line:?}"
            );
        }
    }

    /// The answer of a browse of `path` with Safari in the settings. Safari is
    /// on every Mac.
    fn browsed(
        path: &Path,
        outside_repository: bool,
    ) -> (Result<StatusCode, String>, Option<Handed>) {
        ran_with(
            Request::Browse(path.to_path_buf(), outside_repository),
            &in_safari(),
            Ok(()),
        )
    }

    fn in_safari() -> Settings {
        Settings {
            browser: SAFARI.to_string(),
            ..Settings::default()
        }
    }

    fn safari() -> App {
        let (_, path) = autoreleasepool(|_| apps::with_id(SAFARI)).expect("Safari is installed");

        App {
            id: SAFARI.to_string(),
            path,
        }
    }

    /// The answer of a browse that opens the page at `path` in Safari.
    fn opened(path: &Path) -> (Result<StatusCode, String>, Option<Handed>) {
        let link = page_link(&std::fs::canonicalize(path).unwrap());

        (
            Ok(StatusCode::NO_CONTENT),
            Some(Handed::Opened(link, safari())),
        )
    }

    fn shown(path: &Path) -> (Result<StatusCode, String>, Option<Handed>) {
        (Ok(StatusCode::NO_CONTENT), Some(Handed::Shown(real(path))))
    }

    fn refused() -> (Result<StatusCode, String>, Option<Handed>) {
        (Ok(StatusCode::CONFLICT), None)
    }

    #[test]
    fn a_browse_opens_a_page_in_any_case_and_with_any_mode() {
        let directory = directory("files-browse");

        for (name, mode) in [
            ("page.html", 0o644),
            ("page.htm", 0o644),
            ("PAGE.HTML", 0o644),
            ("program.html", 0o755),
            ("notes (copy).Html", 0o644),
        ] {
            let page = directory.join(name);
            write(&page, mode);

            for outside_repository in [true, false] {
                assert_eq!(
                    browsed(&page, outside_repository),
                    opened(&page),
                    "{name} {outside_repository}"
                );
            }
        }
    }

    #[test]
    fn a_page_in_a_repository_opens_only_without_the_repository_rule() {
        let directory = directory("files-browse-repository");

        for (repository, folder, is_folder) in [
            ("clone", "clone", true),
            ("deep-clone", "deep-clone/docs/en", true),
            ("worktree", "worktree", false),
            ("deep-worktree", "deep-worktree/docs/en", false),
        ] {
            std::fs::create_dir_all(directory.join(folder)).unwrap();
            let git = directory.join(repository).join(".git");
            if is_folder {
                std::fs::create_dir(git).unwrap();
            } else {
                write(&git, 0o644);
            }
            let page = directory.join(folder).join("page.html");
            write(&page, 0o644);

            assert_eq!(browsed(&page, true), refused(), "{folder}");
            assert_eq!(browsed(&page, false), opened(&page), "{folder}");
        }
    }

    #[test]
    fn a_link_to_a_page_in_a_repository_is_in_the_repository() {
        let directory = directory("files-browse-linked");
        std::fs::create_dir_all(directory.join("proj/.git")).unwrap();
        write(&directory.join("proj/page.html"), 0o644);
        let link = directory.join("page.html");
        std::os::unix::fs::symlink(directory.join("proj/page.html"), &link).unwrap();

        assert_eq!(browsed(&link, true), refused());
        assert_eq!(browsed(&link, false), opened(&link));
    }

    #[test]
    fn a_browse_opens_only_a_guarded_regular_page() {
        let directory = directory("files-browse-refused");
        write(&directory.join("notes.txt"), 0o644);
        write(&directory.join("html"), 0o644);
        std::os::unix::fs::symlink(directory.join("notes.txt"), directory.join("page.html"))
            .unwrap();
        std::fs::create_dir(directory.join("folder.html")).unwrap();
        make_alias(&directory.join("notes.txt"), &directory.join("alias.html"));
        std::fs::create_dir(directory.join("shared")).unwrap();
        write(&directory.join("shared/page.html"), 0o644);
        std::fs::set_permissions(
            directory.join("shared"),
            std::fs::Permissions::from_mode(0o777),
        )
        .unwrap();
        for (name, mode) in [("group.html", 0o664), ("all.html", 0o666)] {
            let page = directory.join(name);
            write(&page, mode);
            // A new file gets the group of its folder, which can be `wheel`.
            std::os::unix::fs::chown(&page, None, Some(STAFF)).unwrap();
        }

        for name in [
            "notes.txt",
            "html",
            "page.html",
            "folder.html",
            "alias.html",
            "shared/page.html",
            "group.html",
            "all.html",
        ] {
            let path = directory.join(name);

            assert_eq!(browsed(&path, true), refused(), "{name}");
            assert_eq!(browsed(&path, false), shown(&path), "{name}");
        }
    }

    #[test]
    fn a_page_with_no_browser_does_not_open() {
        for (outside_repository, decided) in [(true, Action::Refuse), (false, Action::Reveal)] {
            assert_eq!(
                browse(
                    Path::new("/x/page.html"),
                    regular(0o644),
                    outside_repository,
                    |_| None
                ),
                decided
            );
        }
    }

    #[test]
    fn a_page_that_the_browser_does_not_open_is_a_failure_with_its_line() {
        let page = directory("files-browse-not-opened").join("page.html");
        write(&page, 0o644);
        let cause = "the app quit".to_string();

        assert_eq!(
            ran_with(
                Request::Browse(page.clone(), true),
                &in_safari(),
                Err(cause.clone())
            )
            .0,
            Err(not_opened(Path::new(&real(&page)), &safari(), &cause))
        );
    }

    #[test]
    fn the_link_of_a_page_leads_to_its_file() {
        let page = directory("files-browse-link").join("my report [v2] #1 é.html");
        write(&page, 0o644);
        let page = std::fs::canonicalize(page).unwrap();
        let link = page_link(&page);

        let read = autoreleasepool(|_| {
            // As `external::launch` reads a link.
            NSURL::URLWithString(&NSString::from_str(link.as_str()))
                .and_then(|link| link.to_file_path())
        });

        // `NSURL` gives the name in another Unicode form.
        assert_eq!(std::fs::canonicalize(read.unwrap()).unwrap(), page);
    }

    /// The browser of `settings` for a page, on a Mac with the browsers
    /// `BROWSER`, `DEV_BROWSER` and `DEFAULT_BROWSER`. `accepted` holds the ids
    /// of those that are in macOS or in an Applications folder.
    fn browser_of(settings: &Settings, accepted: &[&str]) -> Option<String> {
        let installed = [BROWSER, DEV_BROWSER, DEFAULT_BROWSER].map(|id| Browser {
            id: id.to_string(),
            name: id.to_string(),
            default: id == DEFAULT_BROWSER,
        });
        let link = page_link(Path::new("/x/page.html"));

        browser(&link, settings, &installed, |id| {
            accepted
                .contains(&id)
                .then(|| PathBuf::from(format!("/Applications/{id}.app")))
        })
        .map(|app| {
            assert_eq!(
                app.path,
                PathBuf::from(format!("/Applications/{}.app", app.id))
            );
            app.id
        })
    }

    #[test]
    fn a_page_opens_in_the_browser_of_the_settings_or_in_the_default_browser() {
        let all = [BROWSER, DEV_BROWSER, DEFAULT_BROWSER];
        let with = |browser: &str| Settings {
            browser: browser.to_string(),
            dev_browser: DEV_BROWSER.to_string(),
            ..Settings::default()
        };

        for (setting, accepted, chosen) in [
            (BROWSER, &all[..], Some(BROWSER)),
            ("", &all[..], Some(DEFAULT_BROWSER)),
            ("com.example.not-installed", &all[..], Some(DEFAULT_BROWSER)),
            (BROWSER, &all[1..], Some(DEFAULT_BROWSER)),
            (BROWSER, &all[1..2], None),
            ("", &all[..2], None),
        ] {
            assert_eq!(
                browser_of(&with(setting), accepted).as_deref(),
                chosen,
                "{setting} {accepted:?}"
            );
        }
    }

    /// Checks that no page opens in the app `runner` at `path`, as the browser
    /// of the settings and as the macOS default browser.
    fn gets_no_page(runner: &str, path: &Path) {
        for (setting, default, chosen) in [
            (runner, DEFAULT_BROWSER, Some(DEFAULT_BROWSER)),
            (BROWSER, runner, Some(BROWSER)),
            ("", runner, None),
            (runner, runner, None),
        ] {
            let installed = [BROWSER, DEFAULT_BROWSER, runner].map(|id| Browser {
                id: id.to_string(),
                name: id.to_string(),
                default: id == default,
            });
            let settings = Settings {
                browser: setting.to_string(),
                ..Settings::default()
            };
            let link = page_link(Path::new("/x/page.html"));

            let app = browser(&link, &settings, &installed, |id| {
                Some(if id == runner {
                    path.to_path_buf()
                } else {
                    PathBuf::from(format!("/Applications/{id}.app"))
                })
            });

            assert_eq!(
                app.map(|app| app.id).as_deref(),
                chosen,
                "{runner}: {setting} {default}"
            );
        }
    }

    #[test]
    fn a_page_never_opens_in_an_app_that_runs_files() {
        for runner in RUNNER_APPS {
            gets_no_page(runner, Path::new("/Applications/Example.app"));
        }
    }

    #[test]
    fn a_page_never_opens_in_an_app_that_opens_unix_executables() {
        gets_no_page(
            "com.example.terminal",
            Path::new("/System/Applications/Utilities/Terminal.app"),
        );
    }
}
