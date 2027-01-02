//! What stands in for DPAPI and Windows Hello on a Mac (`hello.rs`, shared with Promptly
//! Passwords for Windows): what is kept is locked with a key that lies in the person's keychain,
//! and the system asks for their finger, or the password of this Mac.
//!
//! As on Windows this is a convenience and not what keeps the vault safe: a program that runs as
//! the person could ask the keychain too. macOS asks them before another one gets the key.

use std::sync::{mpsc, Mutex};
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::{NSError, NSString};
use security_framework::passwords;
use zeroize::Zeroizing;

use crate::hello::{ConsentGate, Verdict};

/// What it is called in the keychain, where the person can see it.
const SERVICE: &str = "Promptly unlock key";
/// `errSecItemNotFound`.
const NOT_THERE: i32 = -25300;
const NONCE: usize = 12;

/// Sixteen bytes that nobody can guess, twice.
fn random<const N: usize>() -> Result<[u8; N], String> {
    extern "C" {
        fn getentropy(to: *mut std::ffi::c_void, size: usize) -> i32;
    }
    let mut all = [0u8; N];
    // SAFETY: fills as many bytes as there are. It takes up to 256 at a time.
    match unsafe { getentropy(all.as_mut_ptr().cast(), N) } {
        0 => Ok(all),
        _ => Err("the system gave no random bytes".into()),
    }
}

/// The key for one purpose, made when there is none and `make` says so.
fn key(purpose: &str, make: bool) -> Result<Zeroizing<Vec<u8>>, String> {
    // Two at once would each make one, and what the first locked would never open again.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = crate::state::lock(&ONE);
    match passwords::get_generic_password(SERVICE, purpose) {
        Ok(had) if had.len() == 32 => return Ok(Zeroizing::new(had)),
        Ok(_) if !make => return Err("the key in the keychain is not one of ours".into()),
        Ok(_) => {}
        Err(e) if e.code() == NOT_THERE && make => {}
        Err(e) => return Err(e.to_string()),
    }
    let new = Zeroizing::new(random::<32>()?.to_vec());
    passwords::set_generic_password(SERVICE, purpose, &new).map_err(|e| e.to_string())?;
    Ok(new)
}

fn lock_of(key: &[u8]) -> Result<Aes256Gcm, String> {
    Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())
}

pub fn protect(plain: &[u8], purpose: &str) -> Result<Vec<u8>, String> {
    let nonce = random::<NONCE>()?;
    let what = Payload {
        msg: plain,
        aad: purpose.as_bytes(),
    };
    let locked = lock_of(&key(purpose, true)?)?
        .encrypt(Nonce::from_slice(&nonce), what)
        .map_err(|_| "it could not be locked")?;
    Ok([&nonce[..], &locked].concat())
}

pub fn unprotect(wrapped: &[u8], purpose: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    let (nonce, locked) = wrapped.split_at_checked(NONCE).ok_or("it is damaged")?;
    let what = Payload {
        msg: locked,
        aad: purpose.as_bytes(),
    };
    lock_of(&key(purpose, false)?)?
        .decrypt(Nonce::from_slice(nonce), what)
        .map(Zeroizing::new)
        .map_err(|_| "it is damaged, or was kept by another Mac".into())
}

/// `LAPolicyDeviceOwnerAuthentication`: a finger or a watch, and else the password of this Mac.
const OWNER: isize = 2;
/// `LAErrorUserCancel`, `LAErrorAuthenticationFailed`, `LAErrorSystemCancel`, `LAErrorAppCancel`.
const NO: [isize; 4] = [-2, -1, -4, -9];

#[link(name = "LocalAuthentication", kind = "framework")]
extern "C" {}

fn context() -> Option<Retained<AnyObject>> {
    // SAFETY: a plain new object of a class that is always there.
    unsafe { msg_send![class!(LAContext), new] }
}

pub struct RealGate;

impl ConsentGate for RealGate {
    fn available(&self) -> bool {
        let Some(at) = context() else { return false };
        let none: *mut *mut NSError = std::ptr::null_mut();
        // SAFETY: asks whether it could be asked; nothing is shown.
        unsafe { msg_send![&at, canEvaluatePolicy: OWNER, error: none] }
    }

    fn verify(&self, _: isize, message: &str) -> Verdict {
        // The system's own question can't be answered by a test (`mac-browse.mjs`). Not in an app
        // that anybody is given.
        #[cfg(debug_assertions)]
        if std::env::var_os("PP_SAYS_YES").is_some() {
            return Verdict::Approved;
        }
        let Some(at) = context() else {
            return Verdict::Unavailable;
        };
        let (tx, rx) = mpsc::channel();
        let said = RcBlock::new(move |yes: Bool, e: *mut NSError| {
            // SAFETY: an error, or nothing, for the length of this call.
            let code = unsafe { e.as_ref() }.map_or(0, |e| e.code());
            let _ = tx.send(match yes.as_bool() {
                true => Verdict::Approved,
                false if NO.contains(&code) => Verdict::Cancelled,
                false => Verdict::Unavailable,
            });
        });
        // SAFETY: it keeps what it is handed, and answers on a thread of its own.
        unsafe {
            let why = NSString::from_str(message);
            let _: () = msg_send![&at, evaluatePolicy: OWNER, localizedReason: &*why, reply: &*said];
        }
        // The box stays until somebody answers it, or the system takes it away.
        rx.recv_timeout(Duration::from_secs(180))
            .unwrap_or(Verdict::Cancelled)
    }
}
