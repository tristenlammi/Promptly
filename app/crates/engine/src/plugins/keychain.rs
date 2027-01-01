//! A Mac: what a plugin signs in with lies in the person's own keychain, where the system seals
//! it and asks before another program reads it.

use std::path::Path;

use security_framework::passwords as keychain;

const SERVICE: &str = "Promptly plugins";
/// `errSecItemNotFound`
const NOT_THERE: i32 = -25300;

/// One entry for each plugin of each data folder.
fn account(data: &Path, id: &str) -> String {
    format!("{id} {}", data.display())
}

pub fn get(data: &Path, id: &str) -> Option<Vec<u8>> {
    match keychain::get_generic_password(SERVICE, &account(data, id)) {
        Ok(plain) => Some(plain),
        Err(e) => {
            if e.code() != NOT_THERE {
                tracing::warn!("the keychain did not give what plugin {id} signs in with: {e}");
            }
            None
        }
    }
}

pub fn put(data: &Path, id: &str, plain: &[u8]) -> Result<(), String> {
    keychain::set_generic_password(SERVICE, &account(data, id), plain)
        .map_err(|e| format!("The keychain did not take it: {e}"))
}

pub fn forget(data: &Path, id: &str) -> Result<(), String> {
    match keychain::delete_generic_password(SERVICE, &account(data, id)) {
        Err(e) if e.code() != NOT_THERE => Err(format!(
            "What it signed in with could not be removed from the keychain: {e}"
        )),
        _ => Ok(()),
    }
}
