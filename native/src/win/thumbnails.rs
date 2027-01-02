use crate::protocol::{parse_handle_isize, RectI, ThumbResult, ThumbTarget};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use std::ffi::c_void;
use std::mem::size_of;
use windows::core::VARIANT;
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject,
    GetDC, GetMonitorInfoW, ReleaseDC, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, HDC, HMONITOR, MONITORINFO,
    SRCCOPY,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_ContainerFormatPng,
    GUID_WICPixelFormat32bppBGRA, IWICImagingFactory, WICBitmapEncoderNoCache,
};
use windows::Win32::System::Com::StructuredStorage::{
    CreateStreamOnHGlobal, GetHGlobalFromStream, PROPBAG2,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::UI::WindowsAndMessaging::{
    DrawIconEx, GetClassLongPtrW, GetWindowRect, IsIconic, SendMessageTimeoutW,
    DI_NORMAL, GCLP_HICON, GCLP_HICONSM, HICON, ICON_BIG, ICON_SMALL, ICON_SMALL2,
    PW_RENDERFULLCONTENT, SMTO_ABORTIFHUNG, WM_GETICON,
};

pub fn capture_thumbnails(
    max_w: u32,
    max_h: u32,
    quality: u8,
    items: &[ThumbTarget],
) -> Vec<ThumbResult> {
    let max_w = max_w.clamp(32, 1920);
    let max_h = max_h.clamp(32, 1920);
    let q_f32 = (quality.clamp(10, 100) as f32) / 100.0;

    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let factory: Result<IWICImagingFactory, _> =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER);
        let results = match factory {
            Ok(ref wic) => items
                .iter()
                .map(|item| capture_one(wic, max_w, max_h, q_f32, item))
                .collect(),
            Err(_) => items
                .iter()
                .map(|item| ThumbResult {
                    id: item.id.clone(),
                    jpeg_base64: None,
                    icon_base64: None,
                })
                .collect(),
        };
        if com_ok {
            CoUninitialize();
        }
        results
    }
}

unsafe fn capture_one(
    wic: &IWICImagingFactory,
    max_w: u32,
    max_h: u32,
    quality: f32,
    item: &ThumbTarget,
) -> ThumbResult {
    let mut res = ThumbResult {
        id: item.id.clone(),
        jpeg_base64: None,
        icon_base64: None,
    };
    if item.kind == "monitor" {
        if let Some((bgra, w, h)) = capture_monitor_bgra(item, max_w, max_h) {
            if let Ok(jpeg) = encode_wic(wic, &bgra, w, h, true, quality) {
                res.jpeg_base64 = Some(B64.encode(jpeg));
            }
        }
    } else if let Some(ref hwnd_s) = item.hwnd {
        if let Ok(raw) = parse_handle_isize(hwnd_s) {
            let hwnd = HWND(raw as *mut c_void);
            if let Some((bgra, w, h)) = capture_window_bgra(hwnd, max_w, max_h) {
                if let Ok(jpeg) = encode_wic(wic, &bgra, w, h, true, quality) {
                    res.jpeg_base64 = Some(B64.encode(jpeg));
                }
            }
            if item.icon {
                if let Some(bgra) = capture_window_icon_bgra(hwnd, 32) {
                    if let Ok(png) = encode_wic(wic, &bgra, 32, 32, false, 1.0) {
                        res.icon_base64 = Some(B64.encode(png));
                    }
                }
            }
        }
    }
    res
}

fn fit_size(src_w: i32, src_h: i32, max_w: u32, max_h: u32) -> (u32, u32) {
    let sw = src_w.max(1) as f32;
    let sh = src_h.max(1) as f32;
    let scale = (max_w as f32 / sw).min(max_h as f32 / sh).min(1.0);
    let dw = (sw * scale).round().max(2.0) as u32;
    let dh = (sh * scale).round().max(2.0) as u32;
    (dw, dh)
}

unsafe fn create_top_down_dib(hdc: HDC, w: u32, h: u32) -> Option<(windows::Win32::Graphics::Gdi::HBITMAP, *mut u8)> {
    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let hbm = CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
    if hbm.is_invalid() || bits.is_null() {
        return None;
    }
    Some((hbm, bits as *mut u8))
}

unsafe fn monitor_rect(item: &ThumbTarget) -> Option<RectI> {
    if let Some(r) = item.rect {
        if r.w > 0 && r.h > 0 {
            return Some(r);
        }
    }
    let hm_s = item.hmonitor.as_deref()?;
    let raw = parse_handle_isize(hm_s).ok()?;
    let mut mi = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !GetMonitorInfoW(HMONITOR(raw as *mut c_void), &mut mi).as_bool() {
        return None;
    }
    let rc = mi.rcMonitor;
    Some(RectI {
        x: rc.left,
        y: rc.top,
        w: rc.right - rc.left,
        h: rc.bottom - rc.top,
    })
}

unsafe fn capture_monitor_bgra(
    item: &ThumbTarget,
    max_w: u32,
    max_h: u32,
) -> Option<(Vec<u8>, u32, u32)> {
    let r = monitor_rect(item)?;
    if r.w <= 0 || r.h <= 0 {
        return None;
    }
    let (dw, dh) = fit_size(r.w, r.h, max_w, max_h);
    let screen_dc = GetDC(None);
    if screen_dc.is_invalid() {
        return None;
    }
    let dst_dc = CreateCompatibleDC(screen_dc);
    let Some((hbm, bits)) = create_top_down_dib(dst_dc, dw, dh) else {
        let _ = DeleteDC(dst_dc);
        ReleaseDC(None, screen_dc);
        return None;
    };
    let old = SelectObject(dst_dc, hbm);
    let _ = SetStretchBltMode(dst_dc, HALFTONE);
    let _ = SetBrushOrgEx(dst_dc, 0, 0, None);
    let ok = StretchBlt(
        dst_dc,
        0,
        0,
        dw as i32,
        dh as i32,
        screen_dc,
        r.x,
        r.y,
        r.w,
        r.h,
        SRCCOPY,
    )
    .as_bool();
    let out = if ok {
        let slice = std::slice::from_raw_parts(bits, (dw * dh * 4) as usize);
        let mut buf = slice.to_vec();
        for px in buf.chunks_exact_mut(4) {
            px[3] = 255;
        }
        Some((buf, dw, dh))
    } else {
        None
    };
    SelectObject(dst_dc, old);
    let _ = DeleteObject(hbm);
    let _ = DeleteDC(dst_dc);
    ReleaseDC(None, screen_dc);
    out
}

unsafe fn capture_window_bgra(hwnd: HWND, max_w: u32, max_h: u32) -> Option<(Vec<u8>, u32, u32)> {
    if IsIconic(hwnd).as_bool() {
        return None;
    }
    let mut rc = RECT::default();
    if GetWindowRect(hwnd, &mut rc).is_err() {
        return None;
    }
    let sw = rc.right - rc.left;
    let sh = rc.bottom - rc.top;
    if sw <= 1 || sh <= 1 {
        return None;
    }
    let (dw, dh) = fit_size(sw, sh, max_w, max_h);

    let screen_dc = GetDC(None);
    if screen_dc.is_invalid() {
        return None;
    }
    let src_dc = CreateCompatibleDC(screen_dc);
    let src_bm = CreateCompatibleBitmap(screen_dc, sw, sh);
    if src_bm.is_invalid() {
        let _ = DeleteDC(src_dc);
        ReleaseDC(None, screen_dc);
        return None;
    }
    let old_src = SelectObject(src_dc, src_bm);

    // PW_RENDERFULLCONTENT captures DWM/DirectComposition windows (Chrome, Electron, VS Code)
    let mut captured = PrintWindow(hwnd, src_dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
    if !captured {
        captured = PrintWindow(hwnd, src_dc, PRINT_WINDOW_FLAGS(0)).as_bool();
    }
    if !captured {
        captured = BitBlt(src_dc, 0, 0, sw, sh, screen_dc, rc.left, rc.top, SRCCOPY).is_ok();
    }

    let mut out = None;
    if captured {
        let dst_dc = CreateCompatibleDC(screen_dc);
        if let Some((dst_bm, bits)) = create_top_down_dib(dst_dc, dw, dh) {
            let old_dst = SelectObject(dst_dc, dst_bm);
            let _ = SetStretchBltMode(dst_dc, HALFTONE);
            let _ = SetBrushOrgEx(dst_dc, 0, 0, None);
            if StretchBlt(dst_dc, 0, 0, dw as i32, dh as i32, src_dc, 0, 0, sw, sh, SRCCOPY).as_bool() {
                let slice = std::slice::from_raw_parts(bits, (dw * dh * 4) as usize);
                let mut buf = slice.to_vec();
                // Reject completely zero (black/unrendered) captures so Electron can skip or fallback
                let non_zero = buf.iter().any(|&b| b != 0);
                if non_zero {
                    for px in buf.chunks_exact_mut(4) {
                        px[3] = 255;
                    }
                    out = Some((buf, dw, dh));
                }
            }
            SelectObject(dst_dc, old_dst);
            let _ = DeleteObject(dst_bm);
        }
        let _ = DeleteDC(dst_dc);
    }

    SelectObject(src_dc, old_src);
    let _ = DeleteObject(src_bm);
    let _ = DeleteDC(src_dc);
    ReleaseDC(None, screen_dc);
    out
}

unsafe fn find_window_icon(hwnd: HWND) -> Option<HICON> {
    let mut res: usize = 0;
    for kind in [ICON_BIG, ICON_SMALL2, ICON_SMALL] {
        let ok = SendMessageTimeoutW(
            hwnd,
            WM_GETICON,
            WPARAM(kind as usize),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            40,
            Some(&mut res),
        );
        if ok.0 != 0 && res != 0 {
            return Some(HICON(res as *mut c_void));
        }
    }
    for idx in [GCLP_HICON, GCLP_HICONSM] {
        let v = GetClassLongPtrW(hwnd, idx);
        if v != 0 {
            return Some(HICON(v as *mut c_void));
        }
    }
    None
}

unsafe fn capture_window_icon_bgra(hwnd: HWND, side: u32) -> Option<Vec<u8>> {
    let icon = find_window_icon(hwnd)?;
    let screen_dc = GetDC(None);
    if screen_dc.is_invalid() {
        return None;
    }
    let dst_dc = CreateCompatibleDC(screen_dc);
    let Some((hbm, bits)) = create_top_down_dib(dst_dc, side, side) else {
        let _ = DeleteDC(dst_dc);
        ReleaseDC(None, screen_dc);
        return None;
    };
    let old = SelectObject(dst_dc, hbm);
    let len = (side * side * 4) as usize;
    std::ptr::write_bytes(bits, 0, len);
    let ok = DrawIconEx(dst_dc, 0, 0, icon, side as i32, side as i32, 0, None, DI_NORMAL).is_ok();
    let out = if ok {
        let buf = std::slice::from_raw_parts(bits, len).to_vec();
        if buf.iter().any(|&b| b != 0) {
            Some(buf)
        } else {
            None
        }
    } else {
        None
    };
    SelectObject(dst_dc, old);
    let _ = DeleteObject(hbm);
    let _ = DeleteDC(dst_dc);
    ReleaseDC(None, screen_dc);
    out
}

unsafe fn encode_wic(
    wic: &IWICImagingFactory,
    bgra: &[u8],
    width: u32,
    height: u32,
    jpeg: bool,
    quality: f32,
) -> Result<Vec<u8>, String> {
    let stream = CreateStreamOnHGlobal(None, true).map_err(|e| format!("CreateStreamOnHGlobal: {e}"))?;
    let fmt = if jpeg {
        GUID_ContainerFormatJpeg
    } else {
        GUID_ContainerFormatPng
    };
    let encoder = wic
        .CreateEncoder(&fmt, std::ptr::null())
        .map_err(|e| format!("CreateEncoder: {e}"))?;
    encoder
        .Initialize(&stream, WICBitmapEncoderNoCache)
        .map_err(|e| format!("encoder.Initialize: {e}"))?;

    let mut frame = None;
    let mut props = None;
    encoder
        .CreateNewFrame(&mut frame, &mut props)
        .map_err(|e| format!("CreateNewFrame: {e}"))?;
    let frame = frame.ok_or("CreateNewFrame null")?;

    if jpeg {
        if let Some(ref bag) = props {
            let name = crate::win::to_wide("ImageQuality");
            let pb = PROPBAG2 {
                pstrName: windows::core::PWSTR(name.as_ptr() as *mut u16),
                ..Default::default()
            };
            let val = VARIANT::from(quality);
            let _ = bag.Write(1, &pb, &val);
        }
    }
    frame
        .Initialize(props.as_ref())
        .map_err(|e| format!("frame.Initialize: {e}"))?;
    frame
        .SetSize(width, height)
        .map_err(|e| format!("frame.SetSize: {e}"))?;
    let mut pix = GUID_WICPixelFormat32bppBGRA;
    frame
        .SetPixelFormat(&mut pix)
        .map_err(|e| format!("frame.SetPixelFormat: {e}"))?;
    let stride = width * 4;
    frame
        .WritePixels(height, stride, bgra)
        .map_err(|e| format!("frame.WritePixels: {e}"))?;
    frame.Commit().map_err(|e| format!("frame.Commit: {e}"))?;
    encoder.Commit().map_err(|e| format!("encoder.Commit: {e}"))?;

    let hglobal = GetHGlobalFromStream(&stream).map_err(|e| format!("GetHGlobalFromStream: {e}"))?;
    let size = GlobalSize(hglobal);
    let ptr = GlobalLock(hglobal) as *const u8;
    if ptr.is_null() || size == 0 {
        return Err("GlobalLock returned empty buffer".into());
    }
    let bytes = std::slice::from_raw_parts(ptr, size).to_vec();
    let _ = GlobalUnlock(hglobal);
    Ok(bytes)
}
