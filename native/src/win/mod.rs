pub mod live;
pub mod preview;
pub mod thumbnails;
pub mod webcam;

use crate::protocol::{parse_handle_isize, Command, OutMessage};
use crate::{emit_json, SharedOut};
use std::collections::HashMap;
use std::ffi::c_void;
use windows::core::{HSTRING, Interface, PCSTR};
use windows::Graphics::Capture::GraphicsCaptureItem;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Win32::Foundation::{HMODULE, HWND};
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::{
    ID3DBlob, D3D_DRIVER_TYPE_HARDWARE, D3D_FEATURE_LEVEL_11_0,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11PixelShader, ID3D11SamplerState,
    ID3D11VertexShader, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_FILTER_MIN_MAG_MIP_LINEAR,
    D3D11_SAMPLER_DESC, D3D11_SDK_VERSION, D3D11_TEXTURE_ADDRESS_CLAMP,
};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::WinRT::Direct3D11::CreateDirect3D11DeviceFromDXGIDevice;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::System::WinRT::RoGetActivationFactory;

pub const SHADER_SRC: &str = include_str!("../shader.hlsl");

pub struct Engine {
    out: SharedOut,
    previews: HashMap<u32, preview::PreviewSession>,
    live: Option<live::LiveSession>,
}

impl Engine {
    pub fn new(out: SharedOut) -> Self {
        Self {
            out,
            previews: HashMap::new(),
            live: None,
        }
    }

    pub fn handle(&mut self, cmd: Command) {
        match cmd {
            Command::ListThumbnails {
                req,
                width,
                height,
                quality,
                items,
            } => {
                let results = thumbnails::capture_thumbnails(width, height, quality, &items);
                emit_json(
                    &self.out,
                    &OutMessage::Response {
                        req,
                        ok: true,
                        error: None,
                        version: None,
                        items: Some(results),
                        hwnd: None,
                    },
                );
            }
            Command::PreviewStart {
                req,
                id,
                hwnd,
                hmonitor,
                width,
                height,
                max_fps,
                cursor,
                once,
                crop,
            } => {
                if let Some(old) = self.previews.remove(&id) {
                    old.stop();
                }
                match preview::PreviewSession::start(
                    id,
                    hwnd,
                    hmonitor,
                    width,
                    height,
                    max_fps,
                    cursor,
                    once,
                    crop,
                    std::sync::Arc::clone(&self.out),
                ) {
                    Ok(session) => {
                        self.previews.insert(id, session);
                        emit_json(&self.out, &OutMessage::ok(req));
                    }
                    Err(e) => {
                        emit_json(&self.out, &OutMessage::err(req, e));
                    }
                }
            }
            Command::PreviewStop { req, id } => {
                if let Some(old) = self.previews.remove(&id) {
                    old.stop();
                }
                emit_json(&self.out, &OutMessage::ok(req));
            }
            Command::LiveStart {
                req,
                title,
                x,
                y,
                width,
                height,
                capture_width,
                capture_height,
                fps,
                delay_ms,
                hwnd,
                hmonitor,
                crop,
                webcam,
                style,
            } => {
                if let Some(old) = self.live.take() {
                    old.stop();
                }
                let cfg = live::LiveConfig {
                    title,
                    x,
                    y,
                    width,
                    height,
                    capture_width,
                    capture_height,
                    fps,
                    delay_ms,
                    hwnd,
                    hmonitor,
                    crop,
                    webcam,
                    style,
                };
                match live::LiveSession::start(cfg, std::sync::Arc::clone(&self.out)) {
                    Ok((session, win_hwnd)) => {
                        self.live = Some(session);
                        emit_json(
                            &self.out,
                            &OutMessage::Response {
                                req,
                                ok: true,
                                error: None,
                                version: None,
                                items: None,
                                hwnd: Some(win_hwnd.to_string()),
                            },
                        );
                    }
                    Err(e) => {
                        emit_json(&self.out, &OutMessage::err(req, e));
                    }
                }
            }
            Command::LivePose { pose } => {
                if let Some(ref live) = self.live {
                    live.set_pose(pose);
                }
            }
            Command::LiveStop { req } => {
                if let Some(old) = self.live.take() {
                    old.stop();
                }
                emit_json(&self.out, &OutMessage::ok(req));
            }
            Command::Ping { .. } | Command::Shutdown => {}
        }
    }

    pub fn shutdown(&mut self) {
        for (_, p) in self.previews.drain() {
            p.stop();
        }
        if let Some(l) = self.live.take() {
            l.stop();
        }
    }
}

pub fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn create_d3d11_device() -> Result<(ID3D11Device, ID3D11DeviceContext, IDirect3DDevice), String> {
    unsafe {
        let mut device = None;
        let mut context = None;
        let levels = [D3D_FEATURE_LEVEL_11_0];
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            Some(&levels),
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
        .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
        let device = device.ok_or("D3D11CreateDevice returned null device")?;
        let context = context.ok_or("D3D11CreateDevice returned null context")?;
        let dxgi: IDXGIDevice = device.cast().map_err(|e| format!("cast IDXGIDevice: {e}"))?;
        let inspectable = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)
            .map_err(|e| format!("CreateDirect3D11DeviceFromDXGIDevice: {e}"))?;
        let winrt_dev: IDirect3DDevice = inspectable
            .cast()
            .map_err(|e| format!("cast IDirect3DDevice: {e}"))?;
        Ok((device, context, winrt_dev))
    }
}

pub fn create_capture_item(
    hwnd: Option<&str>,
    hmonitor: Option<&str>,
) -> Result<GraphicsCaptureItem, String> {
    unsafe {
        let class_name = HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureItem");
        let interop: IGraphicsCaptureItemInterop = RoGetActivationFactory(&class_name)
            .map_err(|e| format!("GraphicsCaptureItem activation factory: {e}"))?;
        if let Some(h) = hwnd {
            let raw = parse_handle_isize(h)?;
            interop
                .CreateForWindow(HWND(raw as *mut c_void))
                .map_err(|e| format!("CreateForWindow({h}): {e}"))
        } else if let Some(m) = hmonitor {
            let raw = parse_handle_isize(m)?;
            interop
                .CreateForMonitor(HMONITOR(raw as *mut c_void))
                .map_err(|e| format!("CreateForMonitor({m}): {e}"))
        } else {
            Err("capture target requires hwnd or hmonitor".into())
        }
    }
}

fn compile_shader_blob(entry: &str, target: &str) -> Result<ID3DBlob, String> {
    let mut entry_c = entry.as_bytes().to_vec();
    entry_c.push(0);
    let mut target_c = target.as_bytes().to_vec();
    target_c.push(0);
    unsafe {
        let mut code: Option<ID3DBlob> = None;
        let mut err: Option<ID3DBlob> = None;
        let hr = D3DCompile(
            SHADER_SRC.as_ptr() as *const c_void,
            SHADER_SRC.len(),
            PCSTR::null(),
            None,
            None,
            PCSTR(entry_c.as_ptr()),
            PCSTR(target_c.as_ptr()),
            0,
            0,
            &mut code,
            Some(&mut err),
        );
        if let Err(e) = hr {
            let msg = err
                .map(|b| {
                    let slice = std::slice::from_raw_parts(
                        b.GetBufferPointer() as *const u8,
                        b.GetBufferSize(),
                    );
                    String::from_utf8_lossy(slice).trim().to_string()
                })
                .unwrap_or_else(|| e.to_string());
            return Err(format!("D3DCompile({entry}): {msg}"));
        }
        code.ok_or_else(|| format!("D3DCompile({entry}) returned null blob"))
    }
}

pub fn compile_vs(device: &ID3D11Device, entry: &str) -> Result<ID3D11VertexShader, String> {
    let blob = compile_shader_blob(entry, "vs_5_0")?;
    unsafe {
        let bytes = std::slice::from_raw_parts(
            blob.GetBufferPointer() as *const u8,
            blob.GetBufferSize(),
        );
        let mut vs = None;
        device
            .CreateVertexShader(bytes, None, Some(&mut vs))
            .map_err(|e| format!("CreateVertexShader({entry}): {e}"))?;
        vs.ok_or_else(|| format!("CreateVertexShader({entry}) null"))
    }
}

pub fn compile_ps(device: &ID3D11Device, entry: &str) -> Result<ID3D11PixelShader, String> {
    let blob = compile_shader_blob(entry, "ps_5_0")?;
    unsafe {
        let bytes = std::slice::from_raw_parts(
            blob.GetBufferPointer() as *const u8,
            blob.GetBufferSize(),
        );
        let mut ps = None;
        device
            .CreatePixelShader(bytes, None, Some(&mut ps))
            .map_err(|e| format!("CreatePixelShader({entry}): {e}"))?;
        ps.ok_or_else(|| format!("CreatePixelShader({entry}) null"))
    }
}

pub fn create_linear_sampler(device: &ID3D11Device) -> Result<ID3D11SamplerState, String> {
    unsafe {
        let desc = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
            AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
            MaxLOD: f32::MAX,
            ..Default::default()
        };
        let mut samp = None;
        device
            .CreateSamplerState(&desc, Some(&mut samp))
            .map_err(|e| format!("CreateSamplerState: {e}"))?;
        samp.ok_or_else(|| "CreateSamplerState null".into())
    }
}
