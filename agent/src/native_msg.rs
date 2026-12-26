//! Chrome/Edge native messaging stdio protocol: each message is a 4-byte
//! native-endian (little-endian on Windows, which is all this agent
//! targets) u32 length prefix followed by that many bytes of UTF-8 JSON.
//! This is the wire protocol only - independent of Chrome itself, so it's
//! fully testable without a browser (see the round-trip test below).
use serde_json::Value;
use std::io::{self, Read, Write};

/// Reads one native-messaging frame: 4-byte little-endian length, then JSON.
///
/// Returns `Ok(None)` when the other side closes the stream (an end of file before a whole
/// length), so the caller loops until `None`.
///
/// Called by: run_native_host() in main.rs, on stdin.
///
/// # Errors
/// `Err` on I/O failure, a truncated frame, or invalid JSON.
// `<R: Read>` is a template constrained to "anything readable" (stdin in real use, an in-memory
// buffer in the tests).
pub fn read_message<R: Read>(mut r: R) -> io::Result<Option<Value>> {
    let mut len_buf = [0u8; 4];
    match r.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    // The 4-byte length is little-endian.
    let len = u32::from_le_bytes(len_buf) as usize;
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf)?;
    let value: Value =
        serde_json::from_slice(&buf).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    Ok(Some(value))
}

// The mirror image: length, then the JSON bytes, then flush.
/// Writes one native-messaging frame: 4-byte little-endian length, then JSON,
/// then flush (the browser is waiting on the read).
///
/// Called by: run_native_host() in main.rs, on stdout.
///
/// # Errors
/// `Err` on serialization or I/O failure.
pub fn write_message<W: Write>(mut w: W, value: &Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)?;
    let len = bytes.len() as u32;
    w.write_all(&len.to_le_bytes())?;
    w.write_all(&bytes)?;
    w.flush()?;
    Ok(())
}

/// The streams are buffers in memory, so no browser is needed.
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    /// Checks the exact bytes written, then reads them back.
    #[test]
    fn round_trips_a_message() {
        let mut buf = Vec::new();
        let msg = json!({"type": "attest", "deviceId": "abc-123", "requestId": "r1"});
        write_message(&mut buf, &msg).unwrap();

        // Exactly matches Chrome's framing: 4-byte LE length then UTF-8 JSON.
        let json_bytes = serde_json::to_vec(&msg).unwrap();
        assert_eq!(&buf[0..4], &(json_bytes.len() as u32).to_le_bytes());
        assert_eq!(&buf[4..], &json_bytes[..]);

        let read_back = read_message(Cursor::new(buf)).unwrap().unwrap();
        assert_eq!(read_back, msg);
    }

    /// A closed pipe is a normal end, not an error.
    #[test]
    fn returns_none_at_clean_eof() {
        let result = read_message(Cursor::new(Vec::<u8>::new())).unwrap();
        assert!(result.is_none());
    }

    /// Reading one frame doesn't touch the next.
    #[test]
    fn two_messages_back_to_back() {
        let mut buf = Vec::new();
        write_message(&mut buf, &json!({"a": 1})).unwrap();
        write_message(&mut buf, &json!({"b": 2})).unwrap();
        let mut cursor = Cursor::new(buf);
        assert_eq!(read_message(&mut cursor).unwrap().unwrap(), json!({"a": 1}));
        assert_eq!(read_message(&mut cursor).unwrap().unwrap(), json!({"b": 2}));
        assert!(read_message(&mut cursor).unwrap().is_none());
    }
}
