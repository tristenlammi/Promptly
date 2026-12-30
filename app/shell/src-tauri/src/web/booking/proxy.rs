//! The way out for the booking browser. All it loads goes through here (`view: --proxy-server`),
//! so that nothing of it can reach a machine at home: not a link, a picture, a frame, a script,
//! a redirect, or a name that is made to lead to 192.168.1.1. The number a name stands for is
//! looked up here, and the connection goes to the very number that was looked at.
//!
//! It speaks as much of SOCKS 5 (RFC 1928) as the browser uses, and listens on this computer only.

use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::Url;

use super::gate;

const HELLO: Duration = Duration::from_secs(10);
const DIAL: Duration = Duration::from_secs(12);
/// Another number of the same name is tried after this long.
const NEXT: Duration = Duration::from_secs(4);

const NOT_ALLOWED: u8 = 2;
const NOT_REACHED: u8 = 4;
const NOT_UNDERSTOOD: u8 = 7;

/// Whom not to let through, asked anew for each connection.
pub trait Rules: Send + Sync + 'static {
    /// The person's own Promptly.
    fn own(&self) -> Option<Url>;
    fn local(&self) -> bool;
}

/// Begins to listen, for as long as the app runs. Gives the port.
pub async fn start(rules: impl Rules) -> std::io::Result<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let rules = std::sync::Arc::new(rules);
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((from, _)) => {
                    let rules = rules.clone();
                    tokio::spawn(async move {
                        let _ = serve(from, &*rules).await;
                    });
                }
                // Too many at once: it goes on when some have ended.
                Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
            }
        }
    });
    Ok(port)
}

async fn serve(mut from: TcpStream, rules: &impl Rules) -> std::io::Result<()> {
    let asked = tokio::time::timeout(HELLO, asked(&mut from)).await??;
    let (host, port) = match asked {
        Some(to) => to,
        None => return refuse(&mut from, NOT_UNDERSTOOD).await,
    };
    let own = rules.own();
    if gate::may_reach(&host, own.as_ref(), rules.local()).is_err() {
        return refuse(&mut from, NOT_ALLOWED).await;
    }
    let host = host.trim_matches(|c| c == '[' || c == ']').to_owned();
    let looked = tokio::time::timeout(DIAL, tokio::net::lookup_host((host.as_str(), port))).await;
    let Ok(Ok(all)) = looked else {
        return refuse(&mut from, NOT_REACHED).await;
    };
    let mine = own_number();
    let fine: Vec<SocketAddr> = all
        .filter(|at| gate::may_connect(at.ip(), rules.local()) && !beside(at.ip(), mine))
        .collect();
    if fine.is_empty() {
        return refuse(&mut from, NOT_ALLOWED).await;
    }
    let mut to = None;
    for (n, at) in fine.iter().enumerate() {
        let most = if n + 1 < fine.len() { NEXT } else { DIAL };
        if let Ok(Ok(there)) = tokio::time::timeout(most, TcpStream::connect(at)).await {
            to = Some(there);
            break;
        }
    }
    let Some(mut to) = to else {
        return refuse(&mut from, NOT_REACHED).await;
    };
    let _ = (from.set_nodelay(true), to.set_nodelay(true));
    from.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
    tokio::io::copy_bidirectional(&mut from, &mut to).await?;
    Ok(())
}

/// The greeting and where it wants to go. `None`: it asks for something else than a connection.
async fn asked(from: &mut TcpStream) -> std::io::Result<Option<(String, u16)>> {
    let bad = || std::io::Error::from(std::io::ErrorKind::InvalidData);
    if from.read_u8().await? != 5 {
        return Err(bad());
    }
    let mut ways = vec![0; from.read_u8().await?.into()];
    from.read_exact(&mut ways).await?;
    if !ways.contains(&0) {
        from.write_all(&[5, 0xff]).await?;
        return Err(bad());
    }
    from.write_all(&[5, 0]).await?;
    let mut head = [0; 4];
    from.read_exact(&mut head).await?;
    let host = match head[3] {
        1 => {
            let mut ip = [0; 4];
            from.read_exact(&mut ip).await?;
            IpAddr::from(ip).to_string()
        }
        4 => {
            let mut ip = [0; 16];
            from.read_exact(&mut ip).await?;
            format!("[{}]", Ipv6Addr::from(ip))
        }
        3 => {
            let mut name = vec![0; from.read_u8().await?.into()];
            from.read_exact(&mut name).await?;
            String::from_utf8(name).map_err(|_| bad())?
        }
        _ => return Err(bad()),
    };
    let port = from.read_u16().await?;
    Ok((head[0] == 5 && head[1] == 1).then_some((host, port)))
}

async fn refuse(from: &mut TcpStream, why: u8) -> std::io::Result<()> {
    from.write_all(&[5, why, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

/// This computer's own number on the internet, if it has one of the new kind. Nothing is sent.
fn own_number() -> Option<Ipv6Addr> {
    let s = std::net::UdpSocket::bind("[::]:0").ok()?;
    s.connect("[2001:4860:4860::8888]:53").ok()?;
    match s.local_addr().ok()?.ip() {
        IpAddr::V6(ip) if gate::is_public(ip.into()) => Some(ip),
        _ => None,
    }
}

fn beside(ip: IpAddr, mine: Option<Ipv6Addr>) -> bool {
    matches!((ip, mine), (IpAddr::V6(ip), Some(mine)) if gate::is_beside(ip, mine))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct For(bool);
    impl Rules for For {
        fn own(&self) -> Option<Url> {
            Url::parse("https://promptly.example").ok()
        }
        fn local(&self) -> bool {
            self.0
        }
    }

    /// Asks for `name`, as the browser does. What the proxy said, and the connection.
    async fn ask(proxy: u16, name: &str, port: u16) -> (u8, TcpStream) {
        let mut s = TcpStream::connect(("127.0.0.1", proxy)).await.unwrap();
        let mut m = vec![5, 1, 0, 5, 1, 0, 3, name.len() as u8];
        m.extend(name.as_bytes());
        m.extend(port.to_be_bytes());
        s.write_all(&m).await.unwrap();
        let mut said = [0; 12];
        s.read_exact(&mut said).await.unwrap();
        (said[3], s)
    }

    async fn page() -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                let _ = s.write_all(b"hello").await;
            }
        });
        port
    }

    #[tokio::test]
    async fn nothing_at_home_is_reached_through_it() {
        let page = page().await;
        let proxy = start(For(false)).await.unwrap();
        for no in [
            "127.0.0.1",
            "localhost",
            "192.168.1.1",
            "nas",
            "nas.local",
            "promptly.example",
        ] {
            assert_eq!(ask(proxy, no, page).await.0, NOT_ALLOWED, "{no}");
        }
        // As a number too.
        let mut s = TcpStream::connect(("127.0.0.1", proxy)).await.unwrap();
        s.write_all(&[5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, 0, 80])
            .await
            .unwrap();
        let mut said = [0; 12];
        s.read_exact(&mut said).await.unwrap();
        assert_eq!(said[3], NOT_ALLOWED);
    }

    #[tokio::test]
    async fn what_is_allowed_goes_through() {
        let page = page().await;
        let proxy = start(For(true)).await.unwrap();
        let (said, mut s) = ask(proxy, "localhost", page).await;
        let mut hello = String::new();
        s.read_to_string(&mut hello).await.unwrap();
        assert_eq!((said, hello.as_str()), (0, "hello"));
        assert_eq!(ask(proxy, "192.168.1.1", page).await.0, NOT_ALLOWED);
    }

    #[test]
    fn a_name_that_leads_home_is_no_way_in() {
        // What a name was found to stand for is looked at as if it had been asked for itself.
        for no in ["192.168.1.1", "127.0.0.1", "::1", "fd12::1"] {
            assert!(!gate::may_connect(no.parse().unwrap(), false));
        }
        let mine = "2a02:1234:5678:9a01::5".parse().ok();
        assert!(beside("2a02:1234:5678:9a01::9".parse().unwrap(), mine));
        assert!(!beside("2a02:1234:5678:9a01::9".parse().unwrap(), None));
    }
}
