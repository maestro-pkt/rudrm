//! `rudrm://open?content=<uuid>`: how a web page asks the protected viewer to open
//! an item when the browser extension isn't there (site/history/
//! single-installer-design.md). The link names the item and nothing
//! else: no server (the agent uses its own) and no user (the registered one).
//! Windows hands the whole link to the agent, so it is untrusted input.

use crate::viewer::valid_content_id;

/// What a link starts with.
const PREFIX: &str = "rudrm://open?content=";
/// Chromium-based browsers canonicalize the empty path of a custom-scheme link to `/`.
const PREFIX_SLASH: &str = "rudrm://open/?content=";
/// Longer than any valid link (59 characters), short enough to refuse junk at once.
const MAX_LEN: usize = 200;

/// The content id in a valid link, or why it was refused.
///
/// Called by: the `open-link` command in main.rs, which Windows starts for a `rudrm://` link.
///
/// # Errors
/// `Err` with the reason, which main.rs shows in a message box.
pub fn parse_link(arg: &str) -> Result<String, String> {
    if arg.len() > MAX_LEN {
        return Err("link too long".into());
    }
    let rest = arg
        .strip_prefix(PREFIX)
        .or_else(|| arg.strip_prefix(PREFIX_SLASH))
        .ok_or_else(|| format!("not a rudrm://open link (got {arg:?})"))?;
    // One trailing slash is how some browsers write it; nothing else may follow the id.
    let id = rest.strip_suffix('/').unwrap_or(rest);
    if !valid_content_id(id) {
        return Err("content must be a UUID and the only thing in the link".into());
    }
    Ok(id.to_ascii_lowercase())
}

/// Pure string checks.
#[cfg(test)]
mod tests {
    use super::*;
    /// A valid content id.
    const ID: &str = "123e4567-e89b-12d3-a456-426614174000";

    /// With and without the slashes browsers add, and in upper case.
    #[test]
    fn accepts_the_one_valid_shape() {
        assert_eq!(parse_link(&format!("rudrm://open?content={ID}")).unwrap(), ID);
        assert_eq!(parse_link(&format!("rudrm://open?content={ID}/")).unwrap(), ID);
        assert_eq!(parse_link(&format!("rudrm://open/?content={ID}")).unwrap(), ID);
        assert_eq!(parse_link(&format!("rudrm://open/?content={ID}/")).unwrap(), ID);
        assert_eq!(parse_link(&format!("rudrm://open?content={}", ID.to_uppercase())).unwrap(), ID);
    }

    /// Extra parameters, other hosts, encoded characters: only the exact shape passes.
    #[test]
    fn refuses_everything_else() {
        for bad in [
            format!("http://open?content={ID}"),
            format!("rudrm://open/x?content={ID}"),
            format!("rudrm://evil?content={ID}"),
            format!("rudrm://open?content={ID}&server=https://evil"),
            format!("rudrm://open?content={ID}&user=a@b.c"),
            format!("rudrm://open?user=a@b.c&content={ID}"),
            format!("rudrm://open?content={ID}&content={ID}"),
            format!("rudrm://open?content={ID}#x"),
            format!("rudrm://user@open?content={ID}"),
            format!("rudrm://open:80?content={ID}"),
            format!("rudrm://open?content={ID} "),
            format!("rudrm://open?content=%31{}", &ID[1..]),
            "rudrm://open?content=".to_string(),
            "rudrm://open?content=not-a-uuid".to_string(),
            "rudrm://open".to_string(),
            format!("rudrm://open?content={ID}{}", "a".repeat(200)),
        ] {
            assert!(parse_link(&bad).is_err(), "accepted {bad}");
        }
    }
}
