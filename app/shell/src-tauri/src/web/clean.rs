//! Takes out of an address what only tells a site, or an advertiser, where somebody came from.
//! The page it leads to is the same without. Done with what the person opens or copies; links that
//! are pressed on a page are the ad blocker's to clean (`shield`), by its own, longer list.

use url::Url;

use super::shield::record::is_home;

/// Names that mean this everywhere. One that ends in `*` stands for all that begin with it.
const ANYWHERE: &[&str] = &[
    "utm_*",
    "gclid",
    "gclsrc",
    "dclid",
    "gbraid",
    "wbraid",
    "gad_source",
    "gad_campaignid",
    "srsltid",
    "fbclid",
    "msclkid",
    "yclid",
    "ysclid",
    "twclid",
    "ttclid",
    "li_fat_id",
    "igsh",
    "igshid",
    "mc_cid",
    "mc_eid",
    "mkt_tok",
    "_hsenc",
    "_hsmi",
    "__hstc",
    "__hssc",
    "__hsfp",
    "hsctatracking",
    "vero_id",
    "vero_conv",
    "oly_anon_id",
    "oly_enc_id",
    "rb_clickid",
    "wickedid",
    "_openstat",
    "ml_subscriber",
    "ml_subscriber_hash",
    "_branch_match_id",
    "_branch_referrer",
];

/// Names that mean this on one site, and may mean something else on another.
const HERE: &[(&[&str], &[&str])] = &[
    (&["youtube.com", "youtu.be"], &["si", "pp", "feature"]),
    (&["spotify.com"], &["si", "sp_cid"]),
    (&["x.com", "twitter.com"], &["s", "t", "ref_src", "ref_url"]),
    (
        &["tiktok.com"],
        &["_t", "_r", "is_from_webapp", "sender_device"],
    ),
    (
        &["reddit.com"],
        &["share_id", "rdt", "ref_source", "ref_campaign"],
    ),
    (
        &["ebay.com", "ebay.com.au", "ebay.co.uk"],
        &["_trkparms", "_trksid", "mkcid", "mkevt", "mkrid", "campid"],
    ),
];

/// An address with one of these was signed as a whole: with anything gone it no longer works.
const SIGNED: &[&str] = &[
    "sig",
    "signature",
    "sign",
    "hmac",
    "x-amz-signature",
    "x-goog-signature",
    "expires",
    "token",
];

fn under(host: &str, site: &str) -> bool {
    host == site || host.strip_suffix(site).is_some_and(|h| h.ends_with('.'))
}

/// `amazon.` in any country.
fn is_amazon(host: &str) -> bool {
    let host = host.strip_prefix("www.").unwrap_or(host);
    host.strip_prefix("amazon.")
        .is_some_and(|end| end.len() <= 6)
}

fn is_among(name: &str, list: &[&str]) -> bool {
    list.iter().any(|one| match one.strip_suffix('*') {
        Some(start) => name.starts_with(start),
        None => *one == name,
    })
}

/// For copying: the shorter address, where there is one.
pub fn shorter(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let out = clean(&url);
    (out != url).then(|| out.into())
}

/// The same address without them. The rest of it stays as it was written, letter for letter.
pub fn clean(url: &Url) -> Url {
    let mut out = url.clone();
    let host = match url.host_str() {
        Some(host) if matches!(url.scheme(), "http" | "https") && !is_home(host) => host,
        _ => return out,
    };
    let amazon = is_amazon(host);
    if amazon {
        // `/dp/B0…/ref=sr_1_1`: how it was found.
        if let Some(at) = url.path().find("/ref=") {
            out.set_path(&url.path()[..at]);
        }
    }
    let Some(query) = url.query() else { return out };
    let names = || {
        query
            .split('&')
            .map(|p| p.split('=').next().unwrap_or("").to_ascii_lowercase())
    };
    if names().any(|n| SIGNED.contains(&n.as_str())) {
        return url.clone();
    }
    let own = HERE
        .iter()
        .filter(|(sites, _)| sites.iter().any(|s| under(host, s)));
    let own: Vec<&str> = own.flat_map(|(_, names)| names.iter().copied()).collect();
    const AMAZON: &[&str] = &[
        "pd_rd_*",
        "pf_rd_*",
        "ref",
        "ref_",
        "content-id",
        "crid",
        "sprefix",
        "qid",
        "dib",
        "dib_tag",
    ];
    let left: Vec<&str> = (query.split('&').zip(names()))
        .filter(|(_, n)| {
            !is_among(n, ANYWHERE) && !is_among(n, &own) && !(amazon && is_among(n, AMAZON))
        })
        .map(|(part, _)| part)
        .collect();
    if left.len() < query.split('&').count() {
        out.set_query((!left.is_empty()).then(|| left.join("&")).as_deref());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(url: &str) -> String {
        clean(&Url::parse(url).unwrap()).into()
    }

    #[test]
    fn what_follows_a_person_goes_and_the_rest_stays() {
        assert_eq!(
            of("https://a.org/x?utm_source=n&id=5&fbclid=IwAR"),
            "https://a.org/x?id=5"
        );
        assert_eq!(
            of("https://a.org/x?UTM_Medium=mail#part"),
            "https://a.org/x#part"
        );
        assert_eq!(
            of("https://youtu.be/abc?si=XyZ&t=42"),
            "https://youtu.be/abc?t=42"
        );
        assert_eq!(
            of("https://www.amazon.com.au/Kettle/dp/B01/ref=sr_1_1?crid=2&pd_rd_w=x&th=1"),
            "https://www.amazon.com.au/Kettle/dp/B01?th=1"
        );
        // As it was written, also where it is written oddly.
        assert_eq!(shorter("https://a.org/x?id=5"), None);
        let short = shorter("https://a.org/x?gclid=1");
        assert_eq!(short.as_deref(), Some("https://a.org/x"));
        let odd = "https://a.org/s?q=a%20b+c&&x&r=%C3%A9";
        assert_eq!(of(odd), odd);
        assert_eq!(of(&format!("{odd}&gclid=1")), odd);
    }

    #[test]
    fn what_may_mean_something_is_left_alone() {
        for same in [
            // Another site's `si`, `s`, `t` and `ref`.
            "https://a.org/?si=1&s=2&t=3&ref=4&feature=5",
            "https://notyoutube.com/?si=1",
            "https://github.com/login/oauth/authorize?client_id=1&state=utm_source",
            "https://files.example/x?utm_source=a&X-Amz-Signature=b",
            "https://a.org/confirm?token=1&utm_source=mail",
            "http://192.168.1.10/?utm_source=a",
            "http://nas.local/?gclid=1",
            "mailto:a@b.org?utm_source=1",
            "https://a.org/",
        ] {
            assert_eq!(of(same), same);
        }
    }
}
