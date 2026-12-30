//! When a page cannot be shown. The engine's own error pages are off: the app's page draws one in
//! the tab's place, from what is found out here (`Trouble.tsx`).
//!
//! A site whose certificate does not hold is stopped before anything of it is loaded. The person
//! can go on all the same; then that certificate is kept (`certs.json`) for that host and port,
//! so that a machine of their own asks once, and another certificate there asks again.

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::Manager;
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, ClearServerCertificateErrorActionsCompletedHandler, ContentLoadingEventHandler,
    NavigationCompletedEventHandler, NavigationStartingEventHandler, ProcessFailedEventHandler,
    ServerCertificateErrorDetectedEventHandler,
};
use windows_core::{Interface, BOOL, PWSTR};

use super::{change, dir, label, load, site_of, with, Space};

const FILE: &str = "certs.json";
/// So many certificates the person let pass are kept.
const MOST: usize = 200;
/// A load that broke off is tried once more after so long.
const AGAIN: Duration = Duration::from_millis(250);
/// One that was dropped is mostly followed by another. So long that one has to begin.
const NEXT: Duration = Duration::from_millis(400);

/// A load that is under way.
#[derive(Debug)]
pub struct Going {
    nav: u64,
    to: String,
    /// It sends a form. That is not done twice by itself.
    posts: bool,
    /// The browser itself has stopped it.
    no: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Trouble {
    pub kind: &'static str,
    /// What is wrong with a certificate.
    pub why: Option<&'static str>,
    /// What the server answered, when it did.
    pub status: Option<i32>,
    pub url: String,
    /// The page the tab was at before is still there, under this.
    pub held: bool,
    /// What that page is called.
    #[serde(skip)]
    pub title: String,
}

impl Trouble {
    pub fn crashed(url: &str) -> Self {
        Self {
            kind: "crashed",
            why: None,
            status: None,
            url: url.to_owned(),
            held: false,
            title: String::new(),
        }
    }
}

/// What a `WebErrorStatus` means to a person. `None`: nothing went wrong, it was only stopped.
fn kind_of(status: i32, http: i32) -> Option<(&'static str, Option<&'static str>)> {
    Some(match status {
        1 => ("unsafe", Some("name")),
        2 => ("unsafe", Some("expired")),
        4 => ("unsafe", Some("revoked")),
        3 | 5 => ("unsafe", Some("invalid")),
        6 | 12 => ("refused", None),
        7 => ("slow", None),
        8..=11 => ("cut", None),
        13 => ("name", None),
        14 => return None,
        15 => ("loop", None),
        _ if http >= 400 => ("http", None),
        // This is what is said of a machine that takes no connection.
        0 => ("refused", None),
        _ => ("other", None),
    })
}

/// The same for a page that is not in a tab of the person's.
pub fn of(status: i32, http: i32, url: &str) -> Option<Trouble> {
    let (kind, why) = kind_of(status, http)?;
    let status = (kind == "http").then_some(http);
    Some(Trouble {
        kind,
        why,
        status,
        ..Trouble::crashed(url)
    })
}

/// How a load that brought no page is taken.
#[derive(Debug, PartialEq)]
enum Ends {
    /// It was dropped: another came in its place, it was stopped, or it became a download. The
    /// page the tab was at is still there.
    Dropped,
    /// It broke off, which is mostly over at once: old connections do that, and networks that change.
    Again,
    Told(&'static str, Option<&'static str>),
    /// Stopped, and nothing more to say.
    Quiet,
}

/// `blank`: the engine put an empty page in its place, which it does when a load fails, and not
/// when it is dropped. The status alone does not tell: 9 is said of both.
fn ends(status: i32, http: i32, blank: bool, may_try: bool) -> Ends {
    if !blank && matches!(status, 9 | 14) {
        return Ends::Dropped;
    }
    match kind_of(status, http) {
        None => Ends::Quiet,
        Some(("cut" | "refused" | "other", _)) if blank && may_try => Ends::Again,
        Some((kind, why)) => Ends::Told(kind, why),
    }
}

/// Follows a tab's web view. Called on its own thread.
///
/// # Safety
/// `core` must be the web view of tab `id`, on the thread it was made on.
pub unsafe fn follow(app: &Space, core: &ICoreWebView2, id: u32) -> windows_core::Result<()> {
    let mut token = 0i64;
    core.Settings()?.SetIsBuiltInErrorPageEnabled(false)?;
    let at = app.clone();
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut uri, mut no) = (PWSTR::null(), BOOL::default());
            args.Uri(&mut uri)?;
            args.Cancel(&mut no)?;
            let to = take_pwstr(uri);
            let (mut nav, mut posts) = (0, BOOL::default());
            args.NavigationId(&mut nav)?;
            let _ = args
                .RequestHeaders()
                .and_then(|h| h.Contains(windows_core::w!("Content-Type"), &mut posts));
            // From here on, not only once the first of it arrives.
            if !no.as_bool() && (to.starts_with("http") || to.starts_with("file")) {
                change(&at, id, |t| t.loading = true);
            }
            with(&at, |i| {
                i.stopped.remove(&id);
                let (posts, no) = (posts.as_bool(), no.as_bool());
                i.going.insert(id, Going { nav, to, posts, no });
            });
            Ok(())
        })),
        &mut token,
    )?;
    let at = app.clone();
    core.add_ContentLoading(
        &ContentLoadingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut bad = BOOL::default();
            args.IsErrorPage(&mut bad)?;
            if bad.as_bool() {
                with(&at, |i| i.failed.insert(id));
            } else {
                with(&at, |i| i.failed.remove(&id));
                over(&at, id);
                super::zoom::settle(&at, id);
            }
            Ok(())
        })),
        &mut token,
    )?;
    let at = app.clone();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(core), Some(args)) = (core, args) else {
                return Ok(());
            };
            let mut good = BOOL::default();
            args.IsSuccess(&mut good)?;
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            args.WebErrorStatus(&mut status)?;
            let mut http = 0;
            if let Ok(more) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                more.HttpStatusCode(&mut http)?;
            }
            let mut nav = 0;
            args.NavigationId(&mut nav)?;
            // Another is under way by now, and this one is no longer what the tab is about.
            if with(&at, |i| i.going.get(&id).is_some_and(|g| g.nav != nav)) {
                if with(&at, |i| i.book.get(id).is_some_and(|t| !t.loading)) {
                    change(&at, id, |t| t.loading = true);
                }
                return Ok(());
            }
            let going = with(&at, |i| i.going.remove(&id));
            // A server can say no with a page of its own, which is shown as it is.
            let blank = with(&at, |i| i.failed.remove(&id));
            if with(&at, |i| i.book.get(id).is_some_and(|t| t.loading)) {
                change(&at, id, |t| t.loading = false);
            }
            if good.as_bool() || (!blank && !(1..=15).contains(&status.0)) {
                with(&at, |i| i.tried.remove(&id));
                over(&at, id);
                return Ok(());
            }
            // One that was stopped for its certificate says only that it was stopped.
            let met = with(&at, |i| i.stopped.remove(&id));
            let status = met.unwrap_or(status.0);
            let (posts, no) = going.as_ref().map_or((false, false), |g| (g.posts, g.no));
            // One that began before it was followed is known by where the tab was sent.
            let to = going
                .map(|g| g.to)
                .or_else(|| with(&at, |i| Some(i.book.get(id)?.url.clone())));
            let once = with(&at, |i| i.tried.get(&id) == to.as_ref());
            tracing::debug!(status, http, blank, "a page did not come");
            let (kind, why) = match (ends(status, http, blank, !posts && !once), to.clone()) {
                (Ends::Quiet, _) => return Ok(()),
                (Ends::Dropped, to) => {
                    dropped(&at, id, to.filter(|_| status == 9 && !no && !posts));
                    return Ok(());
                }
                (Ends::Again, Some(to)) => {
                    once_more(&at, id, to);
                    return Ok(());
                }
                (Ends::Again, None) => ("cut", None),
                (Ends::Told(kind, why), _) => (kind, why),
            };
            with(&at, |i| i.tried.remove(&id));
            let mut s = PWSTR::null();
            core.Source(&mut s)?;
            let held = !blank && take_pwstr(s) != "about:blank";
            let status = (kind == "http").then_some(http);
            change(&at, id, |t| {
                t.loading = false;
                // Tried again: the page under it is still the same.
                if let Some(had) = t.trouble.take().filter(|b| b.held && held) {
                    t.title = had.title;
                }
                let url = to.unwrap_or_else(|| t.url.clone());
                let host = Url::parse(&url).ok().and_then(|u| site_of(&u));
                let title = std::mem::replace(&mut t.title, host.unwrap_or_default());
                t.trouble = Some(Trouble {
                    kind,
                    why,
                    status,
                    url,
                    held,
                    title,
                });
            });
            Ok(())
        })),
        &mut token,
    )?;
    let at = app.clone();
    core.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                tracing::warn!("the page of a tab stopped working");
                with(&at, |i| i.going.remove(&id));
                change(&at, id, |t| {
                    t.loading = false;
                    t.trouble = Some(Trouble::crashed(&t.url));
                });
            }
            Ok(())
        })),
        &mut token,
    )?;
    let at = app.clone();
    core.cast::<ICoreWebView2_14>()?
        .add_ServerCertificateErrorDetected(
            &ServerCertificateErrorDetectedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mut uri, mut pem) = (PWSTR::null(), PWSTR::null());
                args.RequestUri(&mut uri)?;
                args.ServerCertificate()?.ToPemEncoding(&mut pem)?;
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                args.ErrorStatus(&mut status)?;
                let to = take_pwstr(uri);
                let site = Url::parse(&to).ok().and_then(|u| site_of(&u));
                let print = format!("{:x}", Sha256::digest(take_pwstr(pem).as_bytes()));
                let fine = site.is_some_and(|site| {
                    let now = with(&at, |i| i.trusting.take_if(|s| *s == site)).is_some();
                    let fine = kept(&at, |c| {
                        if now {
                            c.insert(site.clone(), print.clone());
                        }
                        c.get(&site) == Some(&print)
                    });
                    if now {
                        let _ = write(&at);
                    }
                    tracing::debug!(fine, "a certificate does not hold");
                    if !fine {
                        with(&at, |i| {
                            i.refused.insert(site, print);
                            // Not a picture or a script of the page's.
                            if i.going.get(&id).is_some_and(|g| g.to == to) {
                                i.stopped.insert(id, status.0);
                            }
                        });
                    }
                    fine
                });
                args.SetAction(if fine {
                    COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW
                } else {
                    COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL
                })
            })),
            &mut token,
        )
}

/// A load broke off before anything of it was there: once more, before the person is told.
fn once_more(app: &Space, id: u32, to: String) {
    with(app, |i| i.tried.insert(id, to.clone()));
    change(app, id, |t| t.loading = true);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AGAIN).await;
        // They have gone somewhere else meanwhile.
        if with(&app, |i| i.going.contains_key(&id)) {
            return;
        }
        if let (Some(v), Ok(to)) = (app.get_webview(&label(id)), Url::parse(&to)) {
            let _ = v.navigate(to);
        }
    });
}

/// A load was dropped. The page under it stays as it is, and the address is that page's again. A
/// tab that has no page yet goes where it was sent (`to`) once more, unless that was a download.
fn dropped(app: &Space, id: u32, to: Option<String>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(NEXT).await;
        let busy = with(&app, |i| {
            i.going.contains_key(&id) || i.book.get(id).is_none_or(|t| t.trouble.is_some())
        });
        let Some(v) = app.get_webview(&label(id)).filter(|_| !busy) else {
            return;
        };
        let now = v.url().map(|u| u.to_string()).unwrap_or_default();
        if !now.is_empty() && now != "about:blank" {
            let now = super::shield::plain(now);
            if with(&app, |i| i.book.get(id).is_some_and(|t| t.url != now)) {
                change(&app, id, |t| t.url = now);
            }
            return;
        }
        let Some(to) = to.filter(|to| to.starts_with("http")) else {
            return;
        };
        let (saved, once) = with(&app, |i| {
            let saved = i.downloads.iter().any(|d| d.url == to);
            (saved, i.tried.get(&id) == Some(&to))
        });
        if !saved && !once {
            return once_more(&app, id, to);
        }
        with(&app, |i| i.tried.remove(&id));
        change(&app, id, |t| {
            t.trouble = Some(Trouble {
                kind: if saved { "saved" } else { "cut" },
                url: to,
                ..Trouble::crashed("")
            });
        });
    });
}

/// The page is there again.
fn over(app: &Space, id: u32) {
    if with(app, |i| i.book.get(id).is_some_and(|t| t.trouble.is_some())) {
        change(app, id, |t| t.trouble = None);
    }
}

/// Where to go to try once more.
pub fn again(app: &Space, id: u32) -> Option<Url> {
    with(app, |i| {
        let t = i.book.get(id)?.trouble.as_ref()?;
        (t.kind != "crashed").then(|| Url::parse(&t.url).ok())?
    })
}

/// Back to the page that is still there under the trouble. False when there is none.
pub fn left(app: &Space, id: u32) -> bool {
    let held = with(app, |i| Some(i.book.get(id)?.trouble.as_ref()?.held)).unwrap_or(false);
    let Some(v) = app.get_webview(&label(id)).filter(|_| held) else {
        return false;
    };
    let url = v.url().map(|u| u.to_string()).unwrap_or_default();
    change(app, id, |t| {
        t.title = t.trouble.take().map_or_else(String::new, |b| b.title);
        t.url = url;
    });
    true
}

/// The certificates the person let pass, by site.
fn kept<T>(app: &Space, f: impl FnOnce(&mut HashMap<String, String>) -> T) -> T {
    if with(app, |i| i.certs.is_none()) {
        let had = load(app, FILE).unwrap_or_default();
        with(app, |i| i.certs.get_or_insert(had).len());
    }
    with(app, |i| f(i.certs.get_or_insert_default()))
}

/// Is what is sent to this page open to others, though its address says otherwise?
pub fn exposed(certs: Option<&HashMap<String, String>>, url: &str) -> bool {
    url.starts_with("https:")
        && certs.is_some_and(|c| {
            !c.is_empty()
                && Url::parse(url)
                    .ok()
                    .and_then(|u| site_of(&u))
                    .is_some_and(|s| c.contains_key(&s))
        })
}

/// The certificates of this space are read, so that `exposed` can tell.
pub fn ready(app: &Space) {
    kept(app, |_| ());
}

fn write(app: &Space) -> Result<(), String> {
    if let Some(at) = dir(app) {
        let part = at.join("certs.part");
        let text = kept(app, |c| serde_json::to_vec(c).unwrap_or_default());
        std::fs::create_dir_all(&at)
            .and_then(|()| std::fs::write(&part, text))
            .and_then(|()| std::fs::rename(&part, at.join(FILE)))
            .map_err(|_| "That could not be saved.")?;
    }
    Ok(())
}

/// The person goes on to a site whose certificate does not hold, or no longer wants to.
pub fn trust(app: &Space, id: u32, yes: bool) -> Result<(), String> {
    const NONE: &str = "There is nothing to open here any more.";
    let (url, revoked) = with(app, |i| {
        let t = i.book.get(id)?;
        let bad = t.trouble.as_ref();
        Some((
            bad.map_or(&t.url, |b| &b.url).clone(),
            bad.and_then(|b| b.why) == Some("revoked"),
        ))
    })
    .ok_or(NONE)?;
    let to = Url::parse(&url).map_err(|_| NONE)?;
    let site = site_of(&to).ok_or(NONE)?;
    if yes {
        if revoked {
            return Err("Its certificate was taken back, so this can't be opened.".into());
        }
        // A tab begins to load a moment before it is followed, and a machine at home can be
        // quicker than that. Then it is the certificate that comes now.
        match with(app, |i| i.refused.remove(&site)) {
            None => with(app, |i| i.trusting = Some(site)),
            Some(print) => kept(app, |c| {
                if c.len() >= MOST {
                    c.clear();
                }
                c.insert(site, print);
            }),
        }
    } else {
        kept(app, |c| c.remove(&site));
    }
    write(app)?;
    let Some(v) = app.get_webview(&label(id)) else {
        return Ok(());
    };
    // The engine remembers what it was told, either way, until it is closed.
    let there = v.clone();
    v.with_webview(move |v| {
        let done =
            ClearServerCertificateErrorActionsCompletedHandler::create(Box::new(move |_| {
                let _ = match yes {
                    true => there.navigate(to.clone()),
                    false => there.reload(),
                };
                Ok(())
            }));
        // SAFETY: on the web view's own thread.
        let _ = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_14>())
                .and_then(|c| c.ClearServerCertificateErrorActions(&done))
        };
    })
    .map_err(|e| e.to_string())
}

/// What went wrong, for an agent that opened the page.
pub fn told(t: &Trouble) -> String {
    match t.kind {
        "unsafe" => "The browser stopped this page: the site's certificate does not hold. Only the person can open it.".into(),
        "name" => "No site was found at this address.".into(),
        "slow" => "The site took too long to answer.".into(),
        "refused" => "The site does not answer.".into(),
        "saved" => "This address is a file, which was downloaded. There is no page to see.".into(),
        "cut" => "The connection was cut before the page was there.".into(),
        "loop" => "The site keeps sending the browser from one address to another.".into(),
        "crashed" => "The page stopped working. It can be loaded again.".into(),
        "http" => format!("The site answered with error {} and no page.", t.status.unwrap_or(0)),
        _ => "The page could not be loaded.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_load_that_was_dropped_is_not_one_that_broke_off() {
        // The engine says 9 of a link pressed before the last one came, of a download, and of an
        // answer without a page. The page under it is still there.
        assert_eq!(ends(9, 0, false, true), Ends::Dropped);
        assert_eq!(ends(14, 0, false, true), Ends::Dropped);
        assert_eq!(ends(14, 0, true, true), Ends::Quiet);
        for status in [0, 8, 9, 10, 11, 12, 16] {
            assert_eq!(ends(status, 0, true, true), Ends::Again, "{status}");
            assert!(
                matches!(ends(status, 0, true, false), Ends::Told(..)),
                "{status}"
            );
        }
        // What will be the same the next time is said at once.
        assert_eq!(ends(13, 0, true, true), Ends::Told("name", None));
        assert_eq!(ends(7, 0, true, true), Ends::Told("slow", None));
        assert_eq!(ends(0, 503, true, true), Ends::Told("http", None));
        assert_eq!(
            ends(2, 0, false, true),
            Ends::Told("unsafe", Some("expired"))
        );
    }

    #[test]
    fn what_was_stopped_is_no_trouble() {
        assert_eq!(kind_of(14, 0), None);
        assert_eq!(kind_of(13, 0), Some(("name", None)));
        assert_eq!(kind_of(2, 0), Some(("unsafe", Some("expired"))));
        assert_eq!(kind_of(0, 503), Some(("http", None)));
        assert_eq!(kind_of(0, 0), Some(("refused", None)));
    }

    #[test]
    fn a_page_is_exposed_only_at_the_port_that_was_let_pass() {
        let certs = HashMap::from([("nas.home:8443".to_owned(), "x".to_owned())]);
        assert!(exposed(Some(&certs), "https://nas.home:8443/login"));
        assert!(!exposed(Some(&certs), "https://nas.home/login"));
        assert!(!exposed(Some(&certs), "http://nas.home:8443/"));
        assert!(!exposed(None, "https://nas.home:8443/"));
    }
}
