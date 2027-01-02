mod protocol;
mod ring;

#[cfg(windows)]
mod win;

use protocol::{write_json_frame, Command, OutMessage};
use std::io::{self, BufRead, BufWriter, Write};
use std::sync::{Arc, Mutex};

pub type SharedOut = Arc<Mutex<BufWriter<io::Stdout>>>;

pub fn emit_json(out: &SharedOut, msg: &OutMessage) {
    if let Ok(mut guard) = out.lock() {
        let _ = write_json_frame(&mut *guard, msg);
    }
}

pub fn emit_nv12(out: &SharedOut, stream_id: u32, width: u32, height: u32, nv12: &[u8]) {
    if let Ok(mut guard) = out.lock() {
        let _ = protocol::write_nv12_frame(&mut *guard, stream_id, width, height, nv12);
    }
}

fn main() {
    let out: SharedOut = Arc::new(Mutex::new(BufWriter::with_capacity(256 * 1024, io::stdout())));

    #[cfg(windows)]
    let mut engine = win::Engine::new(Arc::clone(&out));

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cmd: Command = match serde_json::from_str(trimmed) {
            Ok(c) => c,
            Err(e) => {
                emit_json(
                    &out,
                    &OutMessage::Event {
                        event: "protocol-error".into(),
                        id: None,
                        reason: None,
                        fps: None,
                        level: None,
                        width: None,
                        height: None,
                        message: Some(format!("invalid command: {e}")),
                    },
                );
                continue;
            }
        };

        match cmd {
            Command::Ping { req } => {
                emit_json(
                    &out,
                    &OutMessage::Response {
                        req,
                        ok: true,
                        error: None,
                        version: Some(env!("CARGO_PKG_VERSION").into()),
                        items: None,
                        hwnd: None,
                    },
                );
            }
            Command::Shutdown => {
                break;
            }
            #[cfg(windows)]
            other => {
                engine.handle(other);
            }
            #[cfg(not(windows))]
            other => {
                let req = match other {
                    Command::ListThumbnails { req, .. }
                    | Command::PreviewStart { req, .. }
                    | Command::PreviewStop { req, .. }
                    | Command::LiveStart { req, .. }
                    | Command::LiveStop { req }
                    | Command::MicMeterStart { req }
                    | Command::MicMeterStop { req } => Some(req),
                    Command::LivePose { .. } | Command::Ping { .. } | Command::Shutdown => None,
                };
                if let Some(req) = req {
                    emit_json(&out, &OutMessage::err(req, "native helper requires Windows"));
                }
            }
        }
    }

    #[cfg(windows)]
    engine.shutdown();

    if let Ok(mut guard) = out.lock() {
        let _ = guard.flush();
    };
}
