//! Which device is which, and whose yes counts.
//!
//! Every device holds a key pair ([`Me`] is this computer's own). A computer that is asked by a
//! device it does not know shows six digits, and so does the device; the person compares them.
//! They are made from both keys and from a number of each side, and the device has to commit to
//! its own before it hears the other: whoever sits between the two (the server) and pretends to
//! be each to the other gets the same digits on both only by a guess, one in a million.
//!
//! The yes is worth something at the person's other computers as well: it is a [`Vouch`], signed
//! by a device they may know already. So nobody has to go to each of them.

use std::path::Path;
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const FILE: &str = "device.key";
/// A vouch older than this is worth nothing: as long as a device is remembered unused.
pub const VOUCH_FOR: u64 = 90 * 24 * 60 * 60;
/// Clocks differ.
const AHEAD: u64 = 24 * 60 * 60;
/// So many a device shows at most.
pub const MOST_VOUCHES: usize = 12;

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A number nobody can guess.
pub fn nonce() -> String {
    let one = || uuid::Uuid::new_v4().simple().to_string();
    one() + &one()
}

/// A public key as it is written everywhere, and the short name made from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Key {
    pub text: String,
    pub id: String,
    key: VerifyingKey,
}

impl Key {
    /// One key, one id: however the key was written.
    pub fn read(text: &str) -> Option<Self> {
        Some(Self::of(
            VerifyingKey::from_sec1_bytes(&BASE64.decode(text).ok()?).ok()?,
        ))
    }

    fn of(key: VerifyingKey) -> Self {
        let whole = key.to_encoded_point(false);
        Self {
            text: BASE64.encode(whole.as_bytes()),
            id: hex(&Sha256::digest(whole.as_bytes())[..12]),
            key,
        }
    }

    pub fn signed(&self, words: &str, sig: &str) -> bool {
        BASE64
            .decode(sig)
            .ok()
            .and_then(|b| Signature::from_slice(&b).ok())
            .is_some_and(|s| self.key.verify(words.as_bytes(), &s).is_ok())
    }
}

/// This computer, as its person's other computers know it.
pub struct Me {
    secret: SigningKey,
    pub key: Key,
}

impl Me {
    /// Made at the first use, and the same from then on. One that cannot be kept is one for now:
    /// it has to be let in again next time.
    pub fn load(dir: &Path) -> Arc<Self> {
        let file = dir.join(FILE);
        let kept = std::fs::read(&file)
            .ok()
            .and_then(|b| SigningKey::from_slice(&b).ok());
        let secret = kept.unwrap_or_else(|| {
            let made = SigningKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
            if let Err(e) = crate::saved::write(dir, FILE, &made.to_bytes()) {
                tracing::warn!("this computer's key could not be kept: {e}");
            }
            made
        });
        let key = Key::of(*secret.verifying_key());
        Arc::new(Self { secret, key })
    }

    pub fn sign(&self, words: &str) -> String {
        let sig: Signature = self.secret.sign(words.as_bytes());
        BASE64.encode(sig.to_bytes())
    }

    /// "That device is the person's own."
    pub fn vouch(&self, device: &str) -> Vouch {
        let at = now();
        Vouch {
            by: self.key.id.clone(),
            at,
            sig: self.sign(&vouch_words(device, at)),
        }
    }
}

/// A device's word for another one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Vouch {
    /// The id of the device that gives it.
    pub by: String,
    pub at: u64,
    pub sig: String,
}

impl Vouch {
    /// Did `by` say it, of `device`, within the last `within` seconds?
    pub fn holds(&self, by: &Key, device: &str, within: u64) -> bool {
        let now = now();
        self.by == by.id
            && self.at <= now + AHEAD
            && now.saturating_sub(self.at) < within
            && by.signed(&vouch_words(device, self.at), &self.sig)
    }
}

/// Keeps the newest word of each, and not too many.
pub fn gather(kept: &mut Vec<Vouch>, new: impl IntoIterator<Item = Vouch>) {
    for v in new {
        if kept.iter().any(|k| k.by == v.by && k.at >= v.at) {
            continue;
        }
        kept.retain(|k| k.by != v.by);
        kept.push(v);
    }
    let now = now();
    kept.retain(|v| now.saturating_sub(v.at) < VOUCH_FOR);
    kept.sort_by_key(|v| std::cmp::Reverse(v.at));
    kept.truncate(MOST_VOUCHES);
}

fn vouch_words(device: &str, at: u64) -> String {
    format!("promptly-projects:vouch:v1:{device}:{at}")
}

/// What a device signs: for this computer, now, and for nothing else.
pub fn device_words(computer: &str, challenge: &str) -> String {
    format!("promptly-projects:v1:{computer}:{challenge}")
}

/// And what the computer signs for the device.
pub fn host_words(computer: &str, theirs: &str, ours: &str) -> String {
    format!("promptly-projects:host:v1:{computer}:{theirs}:{ours}")
}

/// What the device says of its key and number before it hears the computer's.
pub fn commitment(key: &str, nonce: &str) -> String {
    hex(&Sha256::digest(format!(
        "promptly-projects:commit:v2:{key}:{nonce}"
    )))
}

/// The six digits. The first of each pair is the device's.
pub fn code(keys: [&str; 2], nonces: [&str; 2]) -> String {
    let d = Sha256::digest(format!(
        "promptly-projects:code:v2:{}:{}:{}:{}",
        keys[0], keys[1], nonces[0], nonces[1]
    ));
    let n = u32::from_be_bytes([d[0], d[1], d[2], d[3]]) % 1_000_000;
    format!("{:03} {:03}", n / 1000, n % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same words as in `frontend/src/projects/projects.test.ts`.
    #[test]
    fn the_code_and_commitment_are_the_ones_a_page_works_out() {
        assert_eq!(code(["KEY", "HOST"], ["abc", "def"]), "009 927");
        assert_eq!(&commitment("KEY", "abc")[..16], "5deae584c5bda2f1");
    }

    #[test]
    fn a_vouch_is_for_one_device_by_one_device_and_grows_old() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (Me::load(a.path()), Me::load(b.path()));
        let v = a.vouch("d1");
        assert!(v.holds(&a.key, "d1", 60));
        assert!(!v.holds(&a.key, "d2", 60) && !v.holds(&b.key, "d1", 60));
        // Somebody else's word under this one's name.
        let forged = Vouch {
            by: a.key.id.clone(),
            ..b.vouch("d1")
        };
        assert!(!forged.holds(&a.key, "d1", 60));
        let old = Vouch {
            at: v.at - 100,
            sig: a.sign(&vouch_words("d1", v.at - 100)),
            ..v.clone()
        };
        assert!(old.holds(&a.key, "d1", 200) && !old.holds(&a.key, "d1", 60));

        let mut kept = vec![old];
        gather(&mut kept, [v.clone(), b.vouch("d1"), v.clone()]);
        assert_eq!(kept.len(), 2);
        assert!(kept.contains(&v));
    }

    #[test]
    fn the_key_stays_the_same() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Me::load(dir.path()).key, Me::load(dir.path()).key);
    }
}
