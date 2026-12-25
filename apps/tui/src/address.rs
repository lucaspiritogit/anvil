use url::Url;

pub const DEFAULT: &str = "http://127.0.0.1:4780";
const INSECURE: &str = "Anvil has no password, so the terminal app only connects to other machines over HTTPS. Use the Tailscale HTTPS address.";
const INVALID: &str = "Enter the server address, such as https://machine.tailnet.ts.net";

pub fn parse(input: &str) -> Result<String, &'static str> {
    let input = input.trim();
    let url = if input.contains("://") { Url::parse(input) } else { Url::parse(&format!("https://{input}")) }.map_err(|_| INVALID)?;
    let host = url.host_str().filter(|host| !host.is_empty()).ok_or(INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || url.port() == Some(0)
    {
        return Err(INVALID);
    }
    let loopback = matches!(host, "localhost" | "127.0.0.1");
    if url.scheme() == "http" && !loopback {
        return Err(INSECURE);
    }
    let host = if loopback { "127.0.0.1" } else { host };
    let port = url.port().map(|port| format!(":{port}")).unwrap_or_default();
    Ok(format!("{}://{host}{port}", url.scheme()))
}

pub fn is_local(address: &str) -> bool {
    address.starts_with("http://127.0.0.1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_loopback_and_https() {
        assert_eq!(parse("http://localhost:4799/").unwrap(), "http://127.0.0.1:4799");
        assert_eq!(parse(DEFAULT).unwrap(), DEFAULT);
        assert_eq!(parse(" box.tail.ts.net ").unwrap(), "https://box.tail.ts.net");
        assert_eq!(parse("https://box.tail.ts.net:8443").unwrap(), "https://box.tail.ts.net:8443");
    }

    #[test]
    fn refuses_plain_http_to_other_machines() {
        for address in ["http://box.tail.ts.net", "http://192.168.1.4:4780", "http://127.0.0.1.evil.com", "http://0.0.0.0:4780"] {
            assert_eq!(parse(address), Err(INSECURE), "{address}");
        }
    }

    #[test]
    fn refuses_credentials_paths_and_other_schemes() {
        for address in ["https://me:pw@box", "https://box/path", "https://box?x=1", "https://box#x", "ftp://box", "", "https://box:0", "https://box:99999"] {
            assert_eq!(parse(address), Err(INVALID), "{address}");
        }
    }
}
