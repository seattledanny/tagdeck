//! Serato `Markers2` parser.
//!
//! Every track Serato has analyzed carries a `GEOB` ID3v2 frame named
//! `Serato Markers2`. Its `object` field is a base64-encoded payload
//! (with newlines every 72 chars, Serato-style) that decodes to a flat
//! stream of tagged entries:
//!
//!   01 01                              // payload version header
//!   ( <ascii name>\0 <u32 BE length> <payload bytes> )*
//!
//! Known entry names we look at:
//!   CUE      — hot cue point  (index + ms position + RGB + name)
//!   LOOP     — saved loop     (index + start_ms + end_ms + RGB + name)
//!   COLOR    — track color    (4 bytes: 00 RR GG BB)
//!   BPMLOCK / FLIP / unknown — ignored
//!
//! We only need the per-track summary the UI shows, not the full
//! cue/loop detail — `cue_count`, `loop_count`, and the track color.
//!
//! Built against the `id3` crate (already a dep) rather than lofty
//! because id3 surfaces GEOB via `tag.encapsulated_objects()` directly
//! and gracefully tolerates Serato's quirky encoding choices.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use id3::Tag;

#[derive(Debug, Default, Clone, Copy)]
pub struct Markers2Summary {
    pub cue_count: u8,
    pub loop_count: u8,
    /// Packed 0x00RRGGBB. None when the user never set a track color
    /// or the COLOR entry's RGB is Serato's "unset" sentinel.
    pub color: Option<i32>,
}

impl Markers2Summary {
    pub fn is_empty(&self) -> bool {
        self.cue_count == 0 && self.loop_count == 0 && self.color.is_none()
    }
}

/// Extract a Markers2 summary from the file at `path`. Returns
/// `Markers2Summary::default()` for any file we can't read or that
/// doesn't carry a Serato Markers2 frame. Errors are deliberately
/// swallowed — Markers2 is "best effort" enrichment, never a hard
/// failure for the scanner.
pub fn extract(path: &str) -> Markers2Summary {
    let tag = match Tag::read_from_path(path) {
        Ok(t) => t,
        Err(_) => return Markers2Summary::default(),
    };
    for obj in tag.encapsulated_objects() {
        if obj.description == "Serato Markers2" {
            if let Some(s) = parse_payload(&obj.data) {
                return s;
            }
        }
    }
    Markers2Summary::default()
}

fn parse_payload(b64_bytes: &[u8]) -> Option<Markers2Summary> {
    if b64_bytes.is_empty() {
        return None;
    }
    // The GEOB `object` carries: <01 01 ...> base64 chars (line-wrapped)
    // <trailing null>. Skip non-base64 bytes from the head (version
    // header / leading newlines), and strip embedded newlines / nulls
    // from the body so we can decode it as a single string.
    let mut start = 0;
    while start < b64_bytes.len() && !is_b64_char(b64_bytes[start]) {
        start += 1;
    }
    if start >= b64_bytes.len() {
        return None;
    }
    let cleaned: Vec<u8> = b64_bytes[start..]
        .iter()
        .copied()
        .filter(|&c| c != b'\n' && c != b'\r' && c != 0)
        .collect();
    let decoded = match B64.decode(&cleaned) {
        Ok(d) => d,
        Err(_) => return None,
    };
    Some(parse_entries(&decoded))
}

fn is_b64_char(c: u8) -> bool {
    matches!(c,
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'+' | b'/' | b'=')
}

fn parse_entries(payload: &[u8]) -> Markers2Summary {
    let mut s = Markers2Summary::default();
    // Skip the 2-byte payload version header (typically `01 01`).
    if payload.len() < 2 {
        return s;
    }
    let mut i = 2usize;
    while i + 5 <= payload.len() {
        // NUL-terminated entry name.
        let name_end = match payload[i..].iter().position(|&b| b == 0) {
            Some(p) => i + p,
            None => break,
        };
        let name = std::str::from_utf8(&payload[i..name_end]).unwrap_or("");
        let after_name = name_end + 1;
        if after_name + 4 > payload.len() {
            break;
        }
        let len = u32::from_be_bytes([
            payload[after_name],
            payload[after_name + 1],
            payload[after_name + 2],
            payload[after_name + 3],
        ]) as usize;
        let data_start = after_name + 4;
        let data_end = data_start.saturating_add(len);
        if data_end > payload.len() {
            break;
        }
        let data = &payload[data_start..data_end];

        match name {
            "CUE" => s.cue_count = s.cue_count.saturating_add(1),
            "LOOP" => s.loop_count = s.loop_count.saturating_add(1),
            "COLOR" => {
                // Layout: 00 RR GG BB. Treat the all-white / all-black
                // sentinels as "unset" so we don't paint every untouched
                // track the same color.
                if data.len() >= 4 {
                    let r = data[1] as i32;
                    let g = data[2] as i32;
                    let b = data[3] as i32;
                    let rgb = (r << 16) | (g << 8) | b;
                    if rgb != 0xFFFFFF && rgb != 0x000000 {
                        s.color = Some(rgb);
                    }
                }
            }
            _ => { /* BPMLOCK / FLIP / unknown — ignored for summary */ }
        }
        i = data_end;
    }
    s
}
