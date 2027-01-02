use crate::protocol::OutMessage;
use crate::{emit_json, SharedOut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eCapture, eCommunications, eConsole, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_SHAREMODE_SHARED,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};

pub struct MicMeterSession {
    stop_flag: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl MicMeterSession {
    pub fn start(out: SharedOut) -> Result<Self, String> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop_flag);
        let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let handle = thread::Builder::new()
            .name("zoomies-mic-meter".into())
            .spawn(move || {
                run_mic_meter(out, stop_clone, init_tx);
            })
            .map_err(|e| format!("spawn mic-meter thread: {e}"))?;

        match init_rx.recv_timeout(Duration::from_secs(2)) {
            Ok(Ok(())) => Ok(Self {
                stop_flag,
                handle: Some(handle),
            }),
            Ok(Err(e)) => {
                stop_flag.store(true, Ordering::SeqCst);
                let _ = handle.join();
                Err(e)
            }
            Err(_) => {
                stop_flag.store(true, Ordering::SeqCst);
                let _ = handle.join();
                Err("mic meter startup timed out".into())
            }
        }
    }

    pub fn stop(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for MicMeterSession {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
    }
}

fn run_mic_meter(
    out: SharedOut,
    stop: Arc<AtomicBool>,
    init_tx: mpsc::SyncSender<Result<(), String>>,
) {
    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let setup = (|| -> Result<(IAudioClient, IAudioMeterInformation), String> {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("MMDeviceEnumerator: {e}"))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eCapture, eCommunications)
                .or_else(|_| enumerator.GetDefaultAudioEndpoint(eCapture, eConsole))
                .map_err(|e| format!("GetDefaultAudioEndpoint: {e}"))?;
            let client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Activate(IAudioClient): {e}"))?;
            let mix_fmt = client
                .GetMixFormat()
                .map_err(|e| format!("GetMixFormat: {e}"))?;
            // 50 ms shared-mode capture buffer (100-ns units) activates the endpoint meter cleanly
            let init_res = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                0,
                500_000,
                0,
                mix_fmt,
                None,
            );
            CoTaskMemFree(Some(mix_fmt as *const _));
            init_res.map_err(|e| format!("IAudioClient::Initialize: {e}"))?;

            let meter: IAudioMeterInformation = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Activate(IAudioMeterInformation): {e}"))?;
            client
                .Start()
                .map_err(|e| format!("IAudioClient::Start: {e}"))?;
            Ok((client, meter))
        })();

        let (client, meter) = match setup {
            Ok(pair) => {
                let _ = init_tx.send(Ok(()));
                pair
            }
            Err(e) => {
                let _ = init_tx.send(Err(e));
                if com_ok {
                    CoUninitialize();
                }
                return;
            }
        };

        let mut shown: f32 = 0.0;
        let mut last_sent: f32 = -1.0;
        while !stop.load(Ordering::Relaxed) {
            let peak = meter.GetPeakValue().unwrap_or(0.0).clamp(0.0, 1.0);
            // Match studio.tsx MicMeter curve: fast attack, smooth release
            shown = peak.max(shown * 0.78);
            if shown < 0.004 {
                shown = 0.0;
            }
            if (shown - last_sent).abs() > 0.004 {
                last_sent = shown;
                emit_json(
                    &out,
                    &OutMessage::Event {
                        event: "mic-level".into(),
                        id: None,
                        reason: None,
                        fps: None,
                        level: Some(shown),
                        width: None,
                        height: None,
                        message: None,
                    },
                );
            }
            thread::sleep(Duration::from_millis(60));
        }

        let _ = client.Stop();
        drop(meter);
        drop(client);
        if com_ok {
            CoUninitialize();
        }
    }
}
