//! The list that a right-click on the app's icon in the taskbar shows: Multi (the window with the
//! switch) and each side in a window of its own. Windows keeps it, so it is there while the app is
//! not running too; choosing one starts the app with an argument (`apart::asked`), and a second
//! start hands that to the one that runs.

use tauri::AppHandle;
use windows::core::{Interface, HSTRING};
use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
    SetCurrentProcessExplicitAppUserModelID, ShellLink,
};

use crate::apart::{argument, Asked, Side};

/// What Windows knows the app by. The installer's shortcuts carry the same. A copy that runs from
/// a build folder has another, so that it does not write into the list of the installed one.
fn id(app: &AppHandle) -> HSTRING {
    let own = &app.config().identifier;
    let built = std::env::current_exe().is_ok_and(|exe| {
        exe.parent()
            .is_some_and(|dir| dir.ends_with("target/debug") || dir.ends_with("target/release"))
    });
    HSTRING::from(if built {
        format!("{own}.built")
    } else {
        own.clone()
    })
}

/// Before the first window: the taskbar puts those of one name together.
pub fn name_process(app: &AppHandle) {
    // SAFETY: hands over a string that outlives the call.
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&id(app)) } {
        tracing::warn!("Windows was not told the app's name: {e}");
    }
}

fn entries(projects: bool) -> Vec<(&'static str, &'static str, Asked)> {
    let mut all = vec![
        (
            "Multi",
            "One window with the switch at the top",
            Asked::Multi,
        ),
        (
            "Promptly",
            "Only Promptly, in its own window",
            Asked::Only(Side::Promptly),
        ),
    ];
    if cfg!(feature = "browser") {
        all.push((
            "Browser",
            "Only the browser, in its own window",
            Asked::Only(Side::Browser),
        ));
    }
    if projects {
        all.push((
            "Projects",
            "Only Projects, in its own window",
            Asked::Only(Side::Projects),
        ));
    }
    all
}

/// Writes the list. In a thread of its own, as it asks the shell.
pub fn list(app: &AppHandle) {
    let (id, projects) = (id(app), crate::promptly::projects_on(app));
    std::thread::spawn(move || {
        // SAFETY: COM is begun and ended on this thread, around everything that uses it.
        let done = unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let done = write(&id, projects);
            CoUninitialize();
            done
        };
        if let Err(e) = done {
            tracing::warn!("the taskbar's list could not be written: {e}");
        }
    });
}

unsafe fn write(id: &HSTRING, projects: bool) -> windows::core::Result<()> {
    let exe = std::env::current_exe().map_err(|_| windows::core::Error::empty())?;
    let exe = HSTRING::from(exe.as_os_str());
    let list: ICustomDestinationList =
        CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
    list.SetAppID(id)?;
    let mut slots = 0u32;
    let _removed: IObjectArray = list.BeginList(&mut slots)?;
    let all: IObjectCollection =
        CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
    for (name, about, what) in entries(projects) {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&exe)?;
        link.SetArguments(&HSTRING::from(argument(what)))?;
        link.SetDescription(&HSTRING::from(about))?;
        // By its number in the program: less than nothing means that, and not a place in a row.
        let side = match what {
            Asked::Multi => Side::Promptly,
            Asked::Only(side) => side,
        };
        link.SetIconLocation(&exe, -i32::from(crate::marks::number(side)))?;
        let store: IPropertyStore = link.cast()?;
        store.SetValue(&PKEY_Title, &PROPVARIANT::from(name))?;
        store.Commit()?;
        all.AddObject(&link)?;
    }
    list.AddUserTasks(&all.cast::<IObjectArray>()?)?;
    list.CommitList()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_is_in_the_list_only_while_it_is_on() {
        let names = |on| entries(on).iter().map(|e| e.0).collect::<Vec<_>>();
        assert_eq!(names(false), ["Multi", "Promptly", "Browser"]);
        assert_eq!(names(true), ["Multi", "Promptly", "Browser", "Projects"]);
    }
}
