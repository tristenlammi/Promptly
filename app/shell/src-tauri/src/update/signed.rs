//! Is a downloaded installer the owner's, and which version is it? Pure.
//!
//! The app's releases are signed with a key that only the owner holds (`cargo tauri signer`);
//! the public half is built into the app from `update-key.pub`. The server that hands out the
//! installer is trusted with nothing: what it sends counts only when the signature fits, and
//! the version is the one the signature names, so an old release cannot be passed off as new.

use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use semver::Version;

/// The largest signature text read. A real one is under 600 bytes.
pub const MAX_SIGNATURE: usize = 4096;

/// Tauri's tool wraps minisign's own text files in base64.
fn unwrap(text: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .ok()?;
    String::from_utf8(bytes).ok()
}

/// The public key from the text of a `.pub` file. `None` when it is empty or not a key.
pub fn key(text: &str) -> Option<PublicKey> {
    PublicKey::decode(&unwrap(text)?).ok()
}

/// The version `installer` was signed as, when `signature` is `key`'s and names one.
pub fn version(key: &PublicKey, installer: &[u8], signature: &str) -> Option<Version> {
    if signature.len() > MAX_SIGNATURE {
        return None;
    }
    let signature = Signature::decode(&unwrap(signature)?).ok()?;
    // Before the comment is read: the signature covers it too.
    key.verify(installer, &signature, false).ok()?;
    signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .and_then(|v| Version::parse(v).ok())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    // Made by `e2e/lib/test-sign.mjs` with the key printed in RFC 8032 (section 7.1, test 1),
    // which everyone has: good for tests and nothing else.
    pub const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3Qga2V5ClJXUlFVRlJGVTFSSlJOZGFtQUdDc1FxMzFVdiswOGxrQnpvTzRYTHoycVlqSmE4Q0dtajNCMUVhCg==";
    pub const INSTALLER: &[u8] = b"an installer";
    pub const SIGNED_9_8_7: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3Qgc2lnbmF0dXJlClJVUlFVRlJGVTFSSlJOT0dhczVUZU1vRlJxZStSaWtQVWhpL3JkVk1PQzdBUmhJc3h2NFZSN2tnQW5wN3BVV3diT0FZdWY4NGhjRXNBKy9PY1NEQkQzekxjOGdrb3lhUDNnZz0KdHJ1c3RlZCBjb21tZW50OiB0aW1lc3RhbXA6MTc2NjM2MTYwMAlmaWxlOnNldHVwLmV4ZQl2ZXJzaW9uOjkuOC43CmtwbktkeHlYUVVRbk1TYzN1S3JYeVBTbDNRQUI1OVg4YmhqLzZKTlhxQ09oQ1N5dzlHQjVUUDhzUUN5cUdDSHFzWUJCUjQvT3YwTGFkY3NKKzdrUEN3PT0K";
    const SIGNED_WITHOUT_VERSION: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3Qgc2lnbmF0dXJlClJVUlFVRlJGVTFSSlJOT0dhczVUZU1vRlJxZStSaWtQVWhpL3JkVk1PQzdBUmhJc3h2NFZSN2tnQW5wN3BVV3diT0FZdWY4NGhjRXNBKy9PY1NEQkQzekxjOGdrb3lhUDNnZz0KdHJ1c3RlZCBjb21tZW50OiB0aW1lc3RhbXA6MTc2NjM2MTYwMAlmaWxlOnNldHVwLmV4ZQo0NlZvSGViVG9KbVpycnp3RTBXTWFyOWJObHE2Y1V0a3lQV3Jqc3hkdHpDSkVkRkdsOHYvQmZYWnBHcW53VnRwcS83NUFyVVV5YWVXR0dtVDd0QytCdz09Cg==";

    #[test]
    fn a_signed_installer_says_its_version() {
        let key = key(TEST_KEY).unwrap();
        assert_eq!(
            version(&key, INSTALLER, SIGNED_9_8_7),
            Some(Version::new(9, 8, 7))
        );
    }

    #[test]
    fn anything_else_is_refused() {
        let key = key(TEST_KEY).unwrap();
        assert_eq!(version(&key, b"another installer", SIGNED_9_8_7), None);
        assert_eq!(version(&key, INSTALLER, SIGNED_WITHOUT_VERSION), None);
        for not in ["", "x", "AAAA", &"A".repeat(MAX_SIGNATURE + 1)] {
            assert_eq!(version(&key, INSTALLER, not), None);
        }
        // The version in the comment is covered by the signature.
        let text = unwrap(SIGNED_9_8_7).unwrap();
        let forged = text.replace("version:9.8.7", "version:9.9.9");
        assert_ne!(text, forged);
        let forged = base64::engine::general_purpose::STANDARD.encode(forged);
        assert_eq!(version(&key, INSTALLER, &forged), None);
    }

    #[test]
    fn it_reads_what_the_real_tool_makes() {
        // By `cargo tauri signer sign --app-version 0.2.0` (2.12.4), with the test key in that
        // tool's own source.
        const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHQKUldTdC9JVlZoZVNiL2tVVG1hSFRETjRIZXE0a0F6d3dSY2ViYzdrSFh2MjBGWm1jM0NoWVFqM1YK";
        const SIGNED: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTdC9JVlZoZVNiL3U2d1VHREV6OU1LbktVSnBmcFBLZGY2bGNnUXZqRkxuc0RmK0djTlNWMCtlVFArWjhLb2hBQkxkUExJeHp6SFBHcWxuOUd4cThTVE1RYlAwVGx4aEFnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3OTIyODk3CWZpbGU6UHJvbXB0bHkgUHJvamVjdHNfMC4yLjBfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjAuMi4wCjhkMUpNNGpKUG82RDhEREcza2FEZmREcnROQjBwQXZJZUVaQWdYM2JveFZXK2dHWUxRRmJFU2h5bURjQWdBdWVDay95bnpMRUJqRk1FTG9PcnFvR0NnPT0K";
        let key = key(KEY).unwrap();
        assert_eq!(
            version(&key, b"pretend installer\n", SIGNED),
            Some(Version::new(0, 2, 0))
        );
    }

    #[test]
    fn another_key_does_not_fit() {
        // The key in minisign's own documentation.
        let other =
            PublicKey::from_base64("RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3")
                .unwrap();
        assert_eq!(version(&other, INSTALLER, SIGNED_9_8_7), None);
    }

    /// Empty until the owner has made the key; after that it has to be one, and never the
    /// key of these tests.
    #[test]
    fn the_key_built_in_is_a_key_or_nothing() {
        let text = super::super::KEY.trim();
        assert!(text.is_empty() || key(text).is_some());
        assert_ne!(text, TEST_KEY);
    }
}
