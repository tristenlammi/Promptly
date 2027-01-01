//! "Open at sign-in": the app in the list under System Settings, General, Login Items. The system
//! keeps the entry and shows the person that it was added; they can turn it off there as well.

use objc2_service_management::{SMAppService, SMAppServiceStatus};

pub fn is_on() -> bool {
    // SAFETY: plain calls without arguments.
    unsafe { SMAppService::mainAppService().status() == SMAppServiceStatus::Enabled }
}

pub fn set(on: bool) -> Result<(), String> {
    // SAFETY: as above.
    let (done, now) = unsafe {
        let app = SMAppService::mainAppService();
        let done = match on {
            true => app.registerAndReturnError(),
            false => app.unregisterAndReturnError(),
        };
        (done, app.status())
    };
    if on && now == SMAppServiceStatus::RequiresApproval {
        // SAFETY: as above.
        unsafe { SMAppService::openSystemSettingsLoginItems() };
        return Err(
            "Turn Promptly on under Login Items in System Settings, which is open now.".into(),
        );
    }
    // Turning off what was not on is no failure.
    if (now == SMAppServiceStatus::Enabled) == on {
        return Ok(());
    }
    if let Err(e) = done {
        tracing::warn!("the login item could not be changed: {e}");
    }
    Err("The Mac did not let the app change its sign-in setting.".into())
}
