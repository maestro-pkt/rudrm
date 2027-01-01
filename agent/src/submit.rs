//! "Send to RUDRM": the add-in hands over a document, and it is created on the server as a **held**
//! item with **no recipients**. The person sets the rules and people in the console and releases it.
//!
//! The pipe is reachable by code injected into Word (pipe.rs), so the agent, not the add-in, decides
//! who can see what it sends: the request is built here, and only the title, HTML, page setup and
//! reference are taken from the add-in. Never add a `hold`, `recipients` or `status` field.

use crate::device_api::DeviceApi;
use serde_json::{json, Map, Value};
use std::time::{SystemTime, UNIX_EPOCH};

/// The server's `DOC_LIMITS.maxHtmlBytes`.
const MAX_HTML_BYTES: usize = 40 * 1024 * 1024;
/// How long the item stays open unless the person changes it: the console's default.
const DAYS_OPEN: u64 = 30;

/// Seconds since 1970 as an RFC 3339 UTC time (there is no date library here).
fn rfc3339(secs: u64) -> String {
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Howard Hinnant's civil_from_days: days since 1970-01-01 to year, month, day.
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

/// The `POST /api/content` body for one `submit` request. Every other field of `req` is ignored.
///
/// # Errors
/// A missing, empty or oversized field.
pub fn body(req: &Value, now: SystemTime) -> Result<Value, String> {
    let text = |name: &str, max: usize| -> Result<&str, String> {
        req.get(name)
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty() && s.chars().count() <= max)
            .ok_or_else(|| format!("{name} must be 1 to {max} characters"))
    };
    let title = text("title", 200)?;
    let external_ref = text("externalRef", 200)?;
    let html = req
        .get("html")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("html is required")?;
    if html.len() > MAX_HTML_BYTES {
        return Err(format!("the document is over {} MB", MAX_HTML_BYTES / 1024 / 1024));
    }
    let now = now.duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs();
    let mut out: Map<String, Value> = Map::new();
    out.insert("title".into(), json!(title));
    out.insert("contentType".into(), json!("document"));
    out.insert("html".into(), json!(html));
    // The server checks the page setup itself.
    if let Some(page) = req.get("page").filter(|p| !p.is_null()) {
        out.insert("page".into(), page.clone());
    }
    out.insert("externalRef".into(), json!(external_ref));
    out.insert("hold".into(), json!(true));
    out.insert("recipients".into(), json!([]));
    // The console's defaults for a new item (app/utils/policy-form.ts defaultRules).
    out.insert("notBefore".into(), json!(rfc3339(now)));
    out.insert("notAfter".into(), json!(rfc3339(now + DAYS_OPEN * 86_400)));
    out.insert("leaseTtlDefaultSeconds".into(), json!(600));
    out.insert("allowedTiers".into(), json!(["E", "D"]));
    out.insert(
        "policies".into(),
        json!([{ "tier": "E", "canView": true }, { "tier": "D", "canView": true }]),
    );
    Ok(Value::Object(out))
}

/// Creates the held item and answers `{ id, url, existing }`: `url` is its console page, and
/// `existing` says that this reference had already made it.
///
/// Called by: dispatch() in pipe.rs.
///
/// # Errors
/// As for body(), and the server's refusal with its reason.
pub async fn submit(api: &DeviceApi, server: &str, req: &Value) -> Result<Value, String> {
    let made: Value = api.post("/api/content", &body(req, SystemTime::now())?).await?;
    let id = made
        .get("id")
        .and_then(Value::as_str)
        .ok_or("/api/content: no id in the answer")?;
    let existing = made.get("existing").is_some_and(|v| !v.is_null() && v != &json!(false));
    Ok(json!({ "id": id, "url": format!("{}/content/{id}", server.trim_end_matches('/')), "existing": existing }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn request() -> Value {
        json!({ "title": "Plan", "html": "<p>x</p>", "externalRef": "word:1" })
    }
    /// 2026-12-31T21:30:05Z.
    fn now() -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(1_798_752_605)
    }

    #[test]
    fn times_are_rfc_3339() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(951_825_599), "2000-02-29T11:59:59Z");
        assert_eq!(rfc3339(1_798_761_599), "2026-12-31T23:59:59Z");
        assert_eq!(rfc3339(1_798_761_600), "2027-01-01T00:00:00Z");
    }

    #[test]
    fn the_item_is_held_and_addressed_to_nobody_whatever_the_request_says() {
        let mut req = request();
        for (name, value) in [
            ("hold", json!(false)),
            ("recipients", json!([{ "email": "eve@example.com" }])),
            ("status", json!("active")),
            ("policies", json!([{ "tier": "D", "canShare": true }])),
            ("notAfter", json!("2999-01-01T00:00:00Z")),
        ] {
            req[name] = value;
        }
        let out = body(&req, now()).unwrap();
        assert_eq!(out, body(&request(), now()).unwrap());
        assert_eq!(out["hold"], json!(true));
        assert_eq!(out["recipients"], json!([]));
        assert!(out.get("status").is_none());
        assert_eq!(out["notBefore"], "2026-12-31T21:30:05Z");
        assert_eq!(out["notAfter"], "2027-01-30T21:30:05Z");
    }

    #[test]
    fn page_setup_is_copied_and_left_out_when_absent() {
        assert!(body(&request(), now()).unwrap().get("page").is_none());
        let mut req = request();
        req["page"] = json!({ "size": "a4" });
        assert_eq!(body(&req, now()).unwrap()["page"], json!({ "size": "a4" }));
    }

    #[test]
    fn a_missing_or_oversized_field_is_refused() {
        for name in ["title", "html", "externalRef"] {
            let mut req = request();
            req.as_object_mut().unwrap().remove(name);
            assert!(body(&req, now()).unwrap_err().contains(name), "{name}");
        }
        for (name, value) in [("title", "x".repeat(201)), ("externalRef", "x".repeat(201))] {
            let mut req = request();
            req[name] = json!(value);
            assert!(body(&req, now()).unwrap_err().contains(name), "{name}");
        }
        let mut req = request();
        req["html"] = json!("x".repeat(MAX_HTML_BYTES + 1));
        assert_eq!(body(&req, now()).unwrap_err(), "the document is over 40 MB");
    }
}
