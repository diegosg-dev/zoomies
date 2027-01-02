use crate::protocol::{NormRect, OutMessage};
use crate::ring::fast_frame_hash;
use crate::win::{
    compile_ps, compile_vs, create_capture_item, create_d3d11_device, create_linear_sampler,
};
use crate::{emit_json, emit_nv12, SharedOut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Graphics::Direct3D::D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Buffer, ID3D11Device, ID3D11DeviceContext, ID3D11PixelShader, ID3D11RenderTargetView,
    ID3D11SamplerState, ID3D11ShaderResourceView, ID3D11Texture2D, ID3D11VertexShader,
    D3D11_BIND_CONSTANT_BUFFER, D3D11_BIND_RENDER_TARGET,
    D3D11_BUFFER_DESC, D3D11_CPU_ACCESS_READ, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ,
    D3D11_SUBRESOURCE_DATA, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, D3D11_USAGE_IMMUTABLE,
    D3D11_USAGE_STAGING, D3D11_VIEWPORT,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_R8G8_UNORM, DXGI_FORMAT_R8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

pub struct PreviewSession {
    stop_flag: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl PreviewSession {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        id: u32,
        hwnd: Option<String>,
        hmonitor: Option<String>,
        width: u32,
        height: u32,
        max_fps: u32,
        cursor: bool,
        once: bool,
        crop: Option<NormRect>,
        out: SharedOut,
    ) -> Result<Self, String> {
        let width = (width & !1).max(2);
        let height = (height & !1).max(2);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop_flag);
        let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let handle = thread::Builder::new()
            .name(format!("zoomies-preview-{id}"))
            .spawn(move || {
                run_preview_thread(
                    id,
                    hwnd,
                    hmonitor,
                    width,
                    height,
                    max_fps.clamp(1, 120),
                    cursor,
                    once,
                    crop,
                    out,
                    stop_clone,
                    init_tx,
                );
            })
            .map_err(|e| format!("spawn preview thread: {e}"))?;

        match init_rx.recv_timeout(Duration::from_secs(4)) {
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
                Err("preview capture startup timed out".into())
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

impl Drop for PreviewSession {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_preview_thread(
    id: u32,
    hwnd: Option<String>,
    hmonitor: Option<String>,
    width: u32,
    height: u32,
    max_fps: u32,
    cursor: bool,
    once: bool,
    crop: Option<NormRect>,
    out: SharedOut,
    stop: Arc<AtomicBool>,
    init_tx: mpsc::SyncSender<Result<(), String>>,
) {
    let ro_ok = unsafe { RoInitialize(RO_INIT_MULTITHREADED).is_ok() };
    let res = run_preview_inner(
        id,
        hwnd.as_deref(),
        hmonitor.as_deref(),
        width,
        height,
        max_fps,
        cursor,
        once,
        crop,
        &out,
        &stop,
        init_tx,
    );
    if let Err(reason) = res {
        if !stop.load(Ordering::Relaxed) {
            emit_json(
                &out,
                &OutMessage::Event {
                    event: "preview-ended".into(),
                    id: Some(id),
                    reason: Some(reason),
                    fps: None,
                    level: None,
                    width: None,
                    height: None,
                    message: None,
                },
            );
        }
    }
    if ro_ok {
        unsafe { RoUninitialize() };
    }
}

/// Direct GPU BGRA -> NV12 (BT.709 TV range) downscaler:
/// renders Y into R8_UNORM (w x h) and UV into R8G8_UNORM (w/2 x h/2) on GPU,
/// shrinking staging readback from 8.3 MB -> 3.1 MB at 1080p and eliminating CPU YUV conversion.
pub struct GpuDownscaler {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    vs: ID3D11VertexShader,
    ps_y: ID3D11PixelShader,
    ps_uv: ID3D11PixelShader,
    sampler: ID3D11SamplerState,
    cb: ID3D11Buffer,
    y_rt: ID3D11Texture2D,
    y_rtv: ID3D11RenderTargetView,
    y_staging: ID3D11Texture2D,
    uv_rt: ID3D11Texture2D,
    uv_rtv: ID3D11RenderTargetView,
    uv_staging: ID3D11Texture2D,
    pub width: u32,
    pub height: u32,
}

impl GpuDownscaler {
    pub fn new(
        device: ID3D11Device,
        context: ID3D11DeviceContext,
        width: u32,
        height: u32,
        crop: Option<NormRect>,
    ) -> Result<Self, String> {
        let width = (width & !1).max(2);
        let height = (height & !1).max(2);
        let vs = compile_vs(&device, "VSMain")?;
        let ps_y = compile_ps(&device, "PSDownscaleY")?;
        let ps_uv = compile_ps(&device, "PSDownscaleUV")?;
        let sampler = create_linear_sampler(&device)?;
        let crop_arr = match crop {
            Some(c) => [c.x, c.y, c.w, c.h],
            None => [0.0f32, 0.0, 1.0, 1.0],
        };
        unsafe {
            let cb_desc = D3D11_BUFFER_DESC {
                ByteWidth: 16,
                Usage: D3D11_USAGE_IMMUTABLE,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                ..Default::default()
            };
            let init = D3D11_SUBRESOURCE_DATA {
                pSysMem: crop_arr.as_ptr() as *const _,
                ..Default::default()
            };
            let mut cb = None;
            device
                .CreateBuffer(&cb_desc, Some(&init), Some(&mut cb))
                .map_err(|e| format!("CreateBuffer(downscale): {e}"))?;
            let cb = cb.ok_or("downscale cb null")?;

            let mk_pair = |w: u32, h: u32, fmt| -> Result<(ID3D11Texture2D, ID3D11RenderTargetView, ID3D11Texture2D), String> {
                let rt_desc = D3D11_TEXTURE2D_DESC {
                    Width: w,
                    Height: h,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: fmt,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                    ..Default::default()
                };
                let mut rt = None;
                device
                    .CreateTexture2D(&rt_desc, None, Some(&mut rt))
                    .map_err(|e| format!("CreateTexture2D(nv12 rt): {e}"))?;
                let rt = rt.ok_or("nv12 rt null")?;
                let mut rtv = None;
                device
                    .CreateRenderTargetView(&rt, None, Some(&mut rtv))
                    .map_err(|e| format!("CreateRenderTargetView(nv12): {e}"))?;
                let rtv = rtv.ok_or("nv12 rtv null")?;

                let st_desc = D3D11_TEXTURE2D_DESC {
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    ..rt_desc
                };
                let mut staging = None;
                device
                    .CreateTexture2D(&st_desc, None, Some(&mut staging))
                    .map_err(|e| format!("CreateTexture2D(nv12 staging): {e}"))?;
                Ok((rt, rtv, staging.ok_or("nv12 staging null")?))
            };

            let (y_rt, y_rtv, y_staging) = mk_pair(width, height, DXGI_FORMAT_R8_UNORM)?;
            let (uv_rt, uv_rtv, uv_staging) = mk_pair(width / 2, height / 2, DXGI_FORMAT_R8G8_UNORM)?;

            Ok(Self {
                device,
                context,
                vs,
                ps_y,
                ps_uv,
                sampler,
                cb,
                y_rt,
                y_rtv,
                y_staging,
                uv_rt,
                uv_rtv,
                uv_staging,
                width,
                height,
            })
        }
    }

    pub fn downscale_to_nv12(
        &self,
        src: &ID3D11Texture2D,
        nv12_out: &mut [u8],
    ) -> Result<(), String> {
        let w = self.width as usize;
        let h = self.height as usize;
        let y_len = w * h;
        if nv12_out.len() < y_len + y_len / 2 {
            return Err("nv12_out too small".into());
        }
        unsafe {
            let mut srv: Option<ID3D11ShaderResourceView> = None;
            self.device
                .CreateShaderResourceView(src, None, Some(&mut srv))
                .map_err(|e| format!("CreateShaderResourceView(wgc): {e}"))?;
            let srv = srv.ok_or("wgc srv null")?;

            self.context.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            self.context.VSSetShader(&self.vs, None);
            self.context.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
            self.context.PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
            self.context.PSSetShaderResources(0, Some(&[Some(srv)]));

            // Pass 1: Y plane (w x h)
            let vp_y = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: self.width as f32,
                Height: self.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };
            self.context.RSSetViewports(Some(&[vp_y]));
            self.context.OMSetRenderTargets(Some(&[Some(self.y_rtv.clone())]), None);
            self.context.PSSetShader(&self.ps_y, None);
            self.context.Draw(3, 0);

            // Pass 2: UV plane (w/2 x h/2)
            let vp_uv = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: (self.width / 2) as f32,
                Height: (self.height / 2) as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };
            self.context.RSSetViewports(Some(&[vp_uv]));
            self.context.OMSetRenderTargets(Some(&[Some(self.uv_rtv.clone())]), None);
            self.context.PSSetShader(&self.ps_uv, None);
            self.context.Draw(3, 0);

            self.context.PSSetShaderResources(0, Some(&[None]));
            self.context.OMSetRenderTargets(None, None);

            self.context.CopyResource(&self.y_staging, &self.y_rt);
            self.context.CopyResource(&self.uv_staging, &self.uv_rt);

            // Readback Y
            let mut map_y = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(&self.y_staging, 0, D3D11_MAP_READ, 0, Some(&mut map_y))
                .map_err(|e| format!("Map(y_staging): {e}"))?;
            let y_pitch = map_y.RowPitch as usize;
            let y_src = std::slice::from_raw_parts(map_y.pData as *const u8, y_pitch * h);
            if y_pitch == w {
                nv12_out[..y_len].copy_from_slice(&y_src[..y_len]);
            } else {
                for row in 0..h {
                    nv12_out[row * w..(row + 1) * w]
                        .copy_from_slice(&y_src[row * y_pitch..row * y_pitch + w]);
                }
            }
            self.context.Unmap(&self.y_staging, 0);

            // Readback UV
            let uv_h = h / 2;
            let mut map_uv = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(&self.uv_staging, 0, D3D11_MAP_READ, 0, Some(&mut map_uv))
                .map_err(|e| format!("Map(uv_staging): {e}"))?;
            let uv_pitch = map_uv.RowPitch as usize;
            let uv_src = std::slice::from_raw_parts(map_uv.pData as *const u8, uv_pitch * uv_h);
            let uv_dst = &mut nv12_out[y_len..y_len + y_len / 2];
            if uv_pitch == w {
                uv_dst.copy_from_slice(&uv_src[..uv_dst.len()]);
            } else {
                for row in 0..uv_h {
                    uv_dst[row * w..(row + 1) * w]
                        .copy_from_slice(&uv_src[row * uv_pitch..row * uv_pitch + w]);
                }
            }
            self.context.Unmap(&self.uv_staging, 0);
            Ok(())
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_preview_inner(
    id: u32,
    hwnd: Option<&str>,
    hmonitor: Option<&str>,
    width: u32,
    height: u32,
    max_fps: u32,
    cursor: bool,
    once: bool,
    crop: Option<NormRect>,
    out: &SharedOut,
    stop: &Arc<AtomicBool>,
    init_tx: mpsc::SyncSender<Result<(), String>>,
) -> Result<(), String> {
    let setup = (|| -> Result<_, String> {
        let (device, context, winrt_dev) = create_d3d11_device()?;
        let item = create_capture_item(hwnd, hmonitor)?;
        let size = item.Size().map_err(|e| format!("item.Size: {e}"))?;
        if size.Width <= 0 || size.Height <= 0 {
            return Err("capture target has zero size".into());
        }
        let downscaler = GpuDownscaler::new(device, context, width, height, crop)?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &winrt_dev,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )
        .map_err(|e| format!("CreateFreeThreaded: {e}"))?;
        let session = pool
            .CreateCaptureSession(&item)
            .map_err(|e| format!("CreateCaptureSession: {e}"))?;
        let _ = session.SetIsCursorCaptureEnabled(cursor);
        let _ = session.SetIsBorderRequired(false);

        let (ev_tx, ev_rx) = mpsc::sync_channel::<bool>(4);
        let frame_tx = ev_tx.clone();
        let frame_token = pool
            .FrameArrived(&TypedEventHandler::<Direct3D11CaptureFramePool, _>::new(
                move |_, _| {
                    let _ = frame_tx.try_send(true);
                    Ok(())
                },
            ))
            .map_err(|e| format!("FrameArrived: {e}"))?;

        let closed_flag = Arc::new(AtomicBool::new(false));
        let closed_cb = Arc::clone(&closed_flag);
        let closed_tx = ev_tx;
        let closed_token = item
            .Closed(&TypedEventHandler::<GraphicsCaptureItem, _>::new(
                move |_, _| {
                    closed_cb.store(true, Ordering::SeqCst);
                    let _ = closed_tx.try_send(false);
                    Ok(())
                },
            ))
            .map_err(|e| format!("Closed: {e}"))?;

        session
            .StartCapture()
            .map_err(|e| format!("StartCapture: {e}"))?;

        Ok((
            winrt_dev,
            item,
            pool,
            session,
            downscaler,
            ev_rx,
            closed_flag,
            size,
            frame_token,
            closed_token,
        ))
    })();

    let (
        winrt_dev,
        item,
        pool,
        session,
        downscaler,
        ev_rx,
        closed_flag,
        mut pool_size,
        frame_token,
        closed_token,
    ) = match setup {
        Ok(v) => {
            let _ = init_tx.send(Ok(()));
            v
        }
        Err(e) => {
            let _ = init_tx.send(Err(e));
            return Ok(());
        }
    };

    let min_interval = Duration::from_secs_f64(1.0 / max_fps as f64);
    let mut last_sent = Instant::now() - min_interval;
    let mut last_hash: Option<u64> = None;
    let mut nv12 = vec![0u8; (width as usize) * (height as usize) * 3 / 2];
    let mut end_reason: Option<String> = None;

    while !stop.load(Ordering::Relaxed) {
        if closed_flag.load(Ordering::Relaxed) {
            end_reason = Some("gone".into());
            break;
        }
        let _ = ev_rx.recv_timeout(Duration::from_millis(50));
        if stop.load(Ordering::Relaxed) {
            break;
        }
        if closed_flag.load(Ordering::Relaxed) {
            end_reason = Some("gone".into());
            break;
        }

        // Drain to the newest available frame so we never build up latency.
        let mut latest = None;
        while let Ok(frame) = pool.TryGetNextFrame() {
            latest = Some(frame);
        }
        let Some(frame) = latest else {
            continue;
        };

        if let Ok(cur_size) = frame.ContentSize() {
            if cur_size.Width > 0
                && cur_size.Height > 0
                && (cur_size.Width != pool_size.Width || cur_size.Height != pool_size.Height)
            {
                pool_size = SizeInt32 {
                    Width: cur_size.Width,
                    Height: cur_size.Height,
                };
                let _ = pool.Recreate(
                    &winrt_dev,
                    DirectXPixelFormat::B8G8R8A8UIntNormalized,
                    2,
                    pool_size,
                );
            }
        }

        let now = Instant::now();
        if last_hash.is_some() && now.duration_since(last_sent) < min_interval {
            continue;
        }

        let surface = match frame.Surface() {
            Ok(s) => s,
            Err(_) => continue,
        };
        let access: IDirect3DDxgiInterfaceAccess = match surface.cast() {
            Ok(a) => a,
            Err(_) => continue,
        };
        let tex: ID3D11Texture2D = match unsafe { access.GetInterface() } {
            Ok(t) => t,
            Err(_) => continue,
        };

        if downscaler.downscale_to_nv12(&tex, &mut nv12).is_ok() {
            let h = fast_frame_hash(&nv12);
            if last_hash != Some(h) {
                last_hash = Some(h);
                last_sent = now;
                emit_nv12(out, id, width, height, &nv12);
                if once {
                    break;
                }
            }
        }
    }

    let _ = pool.RemoveFrameArrived(frame_token);
    let _ = item.RemoveClosed(closed_token);
    let _ = session.Close();
    let _ = pool.Close();

    if let Some(reason) = end_reason {
        Err(reason)
    } else {
        Ok(())
    }
}
