use crate::protocol::OutMessage;
use crate::ring::{bgra_to_nv12_bt709_tv, fast_frame_hash, CompressedNv12, DelayRing};
use crate::{emit_json, SharedOut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Instant;
use windows::core::PWSTR;
use windows::Win32::Media::MediaFoundation::{
    MFCreateAttributes, MFCreateMediaType, MFCreateSourceReaderFromMediaSource, MFEnumDeviceSources,
    MFShutdown, MFStartup, IMFActivate, IMFMediaSource, IMFMediaType, IMFSourceReader,
    MFMediaType_Video, MFVideoFormat_RGB32, MF_API_VERSION,
    MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
    MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID, MF_MT_FRAME_SIZE, MF_MT_MAJOR_TYPE,
    MF_MT_SUBTYPE, MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, MF_SOURCE_READER_FIRST_VIDEO_STREAM,
    MFSTARTUP_NOSOCKET,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_MULTITHREADED,
};

pub struct WebcamCapture {
    pub ring: Arc<Mutex<DelayRing<CompressedNv12>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl WebcamCapture {
    pub fn start(
        device_hint: String,
        clock_start: Instant,
        out: SharedOut,
    ) -> Self {
        let ring = Arc::new(Mutex::new(DelayRing::new(45)));
        let ring_clone = Arc::clone(&ring);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop);

        let handle = thread::Builder::new()
            .name("zoomies-webcam".into())
            .spawn(move || {
                if let Err(e) = run_webcam(&device_hint, clock_start, &ring_clone, &stop_clone, &out)
                {
                    if !stop_clone.load(Ordering::Relaxed) {
                        emit_json(
                            &out,
                            &OutMessage::Event {
                                event: "live-no-camera".into(),
                                id: None,
                                reason: None,
                                fps: None,
                                level: None,
                                width: None,
                                height: None,
                                message: Some(e),
                            },
                        );
                    }
                }
            })
            .ok();

        Self { ring, stop, handle }
    }

    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for WebcamCapture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

fn run_webcam(
    device_hint: &str,
    clock_start: Instant,
    ring: &Arc<Mutex<DelayRing<CompressedNv12>>>,
    stop: &Arc<AtomicBool>,
    out: &SharedOut,
) -> Result<(), String> {
    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        MFStartup(MF_API_VERSION, MFSTARTUP_NOSOCKET).map_err(|e| format!("MFStartup: {e}"))?;
        let res = run_webcam_inner(device_hint, clock_start, ring, stop, out);
        let _ = MFShutdown();
        if com_ok {
            CoUninitialize();
        }
        res
    }
}

unsafe fn run_webcam_inner(
    device_hint: &str,
    clock_start: Instant,
    ring: &Arc<Mutex<DelayRing<CompressedNv12>>>,
    stop: &Arc<AtomicBool>,
    out: &SharedOut,
) -> Result<(), String> {
    let mut attrs = None;
    MFCreateAttributes(&mut attrs, 1).map_err(|e| format!("MFCreateAttributes: {e}"))?;
    let attrs = attrs.ok_or("MFCreateAttributes null")?;
    attrs
        .SetGUID(
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID,
        )
        .map_err(|e| format!("SetGUID(vidcap): {e}"))?;

    let mut devices_ptr: *mut Option<IMFActivate> = std::ptr::null_mut();
    let mut count: u32 = 0;
    MFEnumDeviceSources(&attrs, &mut devices_ptr, &mut count)
        .map_err(|e| format!("MFEnumDeviceSources: {e}"))?;
    if count == 0 || devices_ptr.is_null() {
        return Err("No camera found.".into());
    }

    let devices = std::slice::from_raw_parts(devices_ptr, count as usize);
    let mut chosen: Option<IMFActivate> = None;
    let hint_lower = device_hint.to_ascii_lowercase();
    for dev in devices.iter().flatten() {
        if chosen.is_none() {
            chosen = Some(dev.clone());
        }
        if hint_lower != "default" && !hint_lower.is_empty() {
            let mut name_ptr = PWSTR::null();
            let mut name_len = 0u32;
            if dev
                .GetAllocatedString(&MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &mut name_ptr, &mut name_len)
                .is_ok()
                && !name_ptr.is_null()
            {
                let name = name_ptr.to_string().unwrap_or_default().to_ascii_lowercase();
                CoTaskMemFree(Some(name_ptr.0 as *const _));
                if name.contains(&hint_lower) {
                    chosen = Some(dev.clone());
                    break;
                }
            }
        }
    }
    CoTaskMemFree(Some(devices_ptr as *const _));

    let activate = chosen.ok_or("No usable camera found.")?;
    let source: IMFMediaSource = activate
        .ActivateObject()
        .map_err(|e| format!("ActivateObject(camera): {e}"))?;

    let mut reader_attrs = None;
    MFCreateAttributes(&mut reader_attrs, 1).map_err(|e| format!("MFCreateAttributes(reader): {e}"))?;
    let reader_attrs = reader_attrs.ok_or("reader_attrs null")?;
    let _ = reader_attrs.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1);

    let reader: IMFSourceReader = MFCreateSourceReaderFromMediaSource(&source, &reader_attrs)
        .map_err(|e| format!("MFCreateSourceReaderFromMediaSource: {e}"))?;

    let target_type: IMFMediaType = MFCreateMediaType().map_err(|e| format!("MFCreateMediaType: {e}"))?;
    target_type
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| format!("SetGUID(major): {e}"))?;
    target_type
        .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)
        .map_err(|e| format!("SetGUID(RGB32): {e}"))?;
    reader
        .SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, None, &target_type)
        .map_err(|e| format!("SetCurrentMediaType(RGB32): {e}"))?;

    let actual = reader
        .GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32)
        .map_err(|e| format!("GetCurrentMediaType: {e}"))?;
    let packed = actual
        .GetUINT64(&MF_MT_FRAME_SIZE)
        .map_err(|e| format!("GetUINT64(FRAME_SIZE): {e}"))?;
    let raw_w = (packed >> 32) as u32;
    let raw_h = (packed & 0xFFFF_FFFF) as u32;
    let width = (raw_w & !1).max(2);
    let height = (raw_h & !1).max(2);

    emit_json(
        out,
        &OutMessage::Event {
            event: "live-webcam-size".into(),
            id: None,
            reason: None,
            fps: None,
            level: None,
            width: Some(width),
            height: Some(height),
            message: None,
        },
    );

    let mut nv12 = vec![0u8; (width as usize) * (height as usize) * 3 / 2];
    let row_pitch = (raw_w as usize) * 4;

    while !stop.load(Ordering::Relaxed) {
        let mut flags = 0u32;
        let mut sample = None;
        let hr = reader.ReadSample(
            MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32,
            0,
            None,
            Some(&mut flags),
            None,
            Some(&mut sample),
        );
        if hr.is_err() {
            break;
        }
        let Some(sample) = sample else {
            continue;
        };
        let Ok(buffer) = sample.ConvertToContiguousBuffer() else {
            continue;
        };
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut cur_len = 0u32;
        if buffer.Lock(&mut ptr, None, Some(&mut cur_len)).is_err() {
            continue;
        }
        let needed = row_pitch * (height as usize);
        if !ptr.is_null() && (cur_len as usize) >= needed {
            let bgra = std::slice::from_raw_parts(ptr, cur_len as usize);
            bgra_to_nv12_bt709_tv(bgra, row_pitch, width as usize, height as usize, &mut nv12);
            let t = clock_start.elapsed().as_secs_f64();
            let compressed = CompressedNv12::compress(width, height, &nv12, fast_frame_hash(&nv12));
            if let Ok(mut guard) = ring.lock() {
                guard.push(t, compressed);
            }
        }
        let _ = buffer.Unlock();
    }

    let _ = source.Shutdown();
    Ok(())
}
