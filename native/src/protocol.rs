use serde::{Deserialize, Serialize};
use std::io::{self, Write};

/// Framed stdout packet kinds:
///   [u8 kind][u32 le payload_len][payload bytes]
pub const FRAME_JSON: u8 = 1;
pub const FRAME_NV12: u8 = 2;

/// Normalized 0..1 sub-rectangle (used when capturing a region of a monitor).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NormRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RectF {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RectI {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThumbTarget {
    pub id: String,
    /// "monitor" or "window"
    pub kind: String,
    #[serde(default)]
    pub hwnd: Option<String>,
    #[serde(default)]
    pub hmonitor: Option<String>,
    #[serde(default)]
    pub rect: Option<RectI>,
    #[serde(default)]
    pub icon: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThumbResult {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jpeg_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_base64: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperLight {
    pub x: f32,
    pub y: f32,
    pub rx: f32,
    pub ry: f32,
    pub r: f32,
    pub g: f32,
    pub b: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveStyle {
    /// 0 = solid, 1 = gradient, 2 = wallpaper, 3 = blur
    pub backdrop_mode: u32,
    pub bg_rgb: [f32; 3],
    pub grad_from: [f32; 3],
    pub grad_to: [f32; 3],
    pub wallpaper_base: [f32; 3],
    #[serde(default)]
    pub wallpaper_lights: Vec<WallpaperLight>,
    pub backdrop_darken: f32,
    pub corner_radius_px: f32,
    pub shadow_rgb: [f32; 3],
    pub shadow_alpha: f32,
    pub shadow_blur_px: f32,
    pub shadow_offset_y_px: f32,
    pub click_rgb: [f32; 3],
    pub webcam_border_rgb: [f32; 3],
    pub webcam_border_alpha: f32,
    pub webcam_border_px: f32,
    pub webcam_mirror: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PoseClick {
    pub x: f32,
    pub y: f32,
    pub radius: f32,
    pub alpha: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PoseWebcam {
    pub rect: RectF,
    pub uv: RectF,
    pub radius: f32,
    pub border_px: f32,
    pub border_alpha: f32,
    pub shadow_alpha: f32,
    pub mirror: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PoseCursor {
    pub visible: bool,
    pub a: [f32; 2],
    pub m: [f32; 2],
    pub b: [f32; 2],
    pub size: f32,
}

/// Compact per-frame pose sent from TypeScript `StreamDirector` + `LiveFace` at 60 Hz.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PoseUpdate {
    /// Target timestamp on the delayed stream clock (seconds, relative to live-start).
    pub delay_sec: f32,
    pub content: RectF,
    pub radius: f32,
    pub covered: bool,
    pub view: RectF,
    pub opens: RectF,
    pub closes: RectF,
    pub screen_width: f32,
    pub screen_height: f32,
    #[serde(default)]
    pub clicks: Vec<PoseClick>,
    #[serde(default)]
    pub cursor: Option<PoseCursor>,
    #[serde(default)]
    pub webcam: Option<PoseWebcam>,
}

/// Commands received on stdin as newline-delimited JSON.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum Command {
    Ping {
        req: u64,
    },
    ListThumbnails {
        req: u64,
        width: u32,
        height: u32,
        #[serde(default = "default_quality")]
        quality: u8,
        items: Vec<ThumbTarget>,
    },
    PreviewStart {
        req: u64,
        id: u32,
        #[serde(default)]
        hwnd: Option<String>,
        #[serde(default)]
        hmonitor: Option<String>,
        width: u32,
        height: u32,
        #[serde(rename = "maxFps", default = "default_preview_fps")]
        max_fps: u32,
        #[serde(default = "default_true")]
        cursor: bool,
        #[serde(default)]
        once: bool,
        #[serde(default)]
        crop: Option<NormRect>,
    },
    PreviewStop {
        req: u64,
        id: u32,
    },
    LiveStart {
        req: u64,
        title: String,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        #[serde(rename = "captureWidth")]
        capture_width: u32,
        #[serde(rename = "captureHeight")]
        capture_height: u32,
        fps: u32,
        #[serde(rename = "delayMs", default = "default_delay_ms")]
        delay_ms: u32,
        #[serde(default)]
        hwnd: Option<String>,
        #[serde(default)]
        hmonitor: Option<String>,
        #[serde(default)]
        crop: Option<NormRect>,
        #[serde(default)]
        webcam: Option<String>,
        style: LiveStyle,
    },
    LivePose {
        pose: PoseUpdate,
    },
    LiveStop {
        req: u64,
    },
    MicMeterStart {
        req: u64,
    },
    MicMeterStop {
        req: u64,
    },
    Shutdown,
}

fn default_quality() -> u8 {
    75
}
fn default_preview_fps() -> u32 {
    24
}
fn default_delay_ms() -> u32 {
    1000
}
fn default_true() -> bool {
    true
}

/// Responses and asynchronous events written as `FRAME_JSON` packets on stdout.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum OutMessage {
    Response {
        req: u64,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        version: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        items: Option<Vec<ThumbResult>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        hwnd: Option<String>,
    },
    Event {
        event: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        fps: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        level: Option<f32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
}

impl OutMessage {
    pub fn ok(req: u64) -> Self {
        Self::Response {
            req,
            ok: true,
            error: None,
            version: None,
            items: None,
            hwnd: None,
        }
    }

    pub fn err(req: u64, msg: impl Into<String>) -> Self {
        Self::Response {
            req,
            ok: false,
            error: Some(msg.into()),
            version: None,
            items: None,
            hwnd: None,
        }
    }
}

pub fn write_json_frame<W: Write>(w: &mut W, msg: &OutMessage) -> io::Result<()> {
    let payload = serde_json::to_vec(msg).map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    let mut hdr = [0u8; 5];
    hdr[0] = FRAME_JSON;
    hdr[1..5].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    w.write_all(&hdr)?;
    w.write_all(&payload)?;
    w.flush()
}

pub fn write_nv12_frame<W: Write>(
    w: &mut W,
    stream_id: u32,
    width: u32,
    height: u32,
    nv12: &[u8],
) -> io::Result<()> {
    let payload_len = 12 + nv12.len();
    let mut hdr = [0u8; 17];
    hdr[0] = FRAME_NV12;
    hdr[1..5].copy_from_slice(&(payload_len as u32).to_le_bytes());
    hdr[5..9].copy_from_slice(&stream_id.to_le_bytes());
    hdr[9..13].copy_from_slice(&width.to_le_bytes());
    hdr[13..17].copy_from_slice(&height.to_le_bytes());
    w.write_all(&hdr)?;
    w.write_all(nv12)?;
    w.flush()
}

#[cfg(test)]
pub fn read_frame<R: io::Read>(r: &mut R) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut hdr = [0u8; 5];
    match r.read_exact(&mut hdr) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let kind = hdr[0];
    let len = u32::from_le_bytes([hdr[1], hdr[2], hdr[3], hdr[4]]) as usize;
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf)?;
    Ok(Some((kind, buf)))
}

pub fn parse_handle_isize(s: &str) -> Result<isize, String> {
    let trimmed = s.trim();
    if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        u64::from_str_radix(hex, 16)
            .map(|v| v as isize)
            .map_err(|_| format!("invalid hex handle: {s}"))
    } else if trimmed.starts_with('-') {
        trimmed
            .parse::<i64>()
            .map(|v| v as isize)
            .map_err(|_| format!("invalid signed handle: {s}"))
    } else {
        trimmed
            .parse::<u64>()
            .map(|v| v as isize)
            .map_err(|_| format!("invalid handle: {s}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn json_and_nv12_framing_round_trip() {
        let mut wire = Vec::new();
        let resp = OutMessage::Response {
            req: 42,
            ok: true,
            error: None,
            version: Some("0.1.0".into()),
            items: None,
            hwnd: None,
        };
        write_json_frame(&mut wire, &resp).unwrap();
        let nv12 = vec![16u8, 235, 128, 128, 80, 90];
        write_nv12_frame(&mut wire, 7, 2, 2, &nv12).unwrap();

        let mut cur = Cursor::new(wire);
        let (k1, p1) = read_frame(&mut cur).unwrap().unwrap();
        assert_eq!(k1, FRAME_JSON);
        let parsed: OutMessage = serde_json::from_slice(&p1).unwrap();
        assert_eq!(parsed, resp);

        let (k2, p2) = read_frame(&mut cur).unwrap().unwrap();
        assert_eq!(k2, FRAME_NV12);
        assert_eq!(u32::from_le_bytes(p2[0..4].try_into().unwrap()), 7);
        assert_eq!(u32::from_le_bytes(p2[4..8].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(p2[8..12].try_into().unwrap()), 2);
        assert_eq!(&p2[12..], &nv12[..]);

        assert!(read_frame(&mut cur).unwrap().is_none());
    }

    #[test]
    fn command_deserialization() {
        let cmd: Command = serde_json::from_str(
            r#"{"op":"preview-start","req":3,"id":9,"hwnd":"12345","width":768,"height":432,"maxFps":20,"once":true}"#,
        )
        .unwrap();
        match cmd {
            Command::PreviewStart { req, id, hwnd, width, height, max_fps, cursor, once, .. } => {
                assert_eq!(req, 3);
                assert_eq!(id, 9);
                assert_eq!(hwnd.as_deref(), Some("12345"));
                assert_eq!((width, height, max_fps, cursor, once), (768, 432, 20, true, true));
            }
            other => panic!("unexpected command: {other:?}"),
        }
    }

    #[test]
    fn handle_parsing_supports_dec_hex_and_negative() {
        assert_eq!(parse_handle_isize("65537").unwrap(), 65537);
        assert_eq!(parse_handle_isize("0x10001").unwrap(), 65537);
        assert_eq!(parse_handle_isize("-65535").unwrap(), -65535);
    }
}
