use crate::protocol::{LiveStyle, NormRect, OutMessage, PoseUpdate};
use crate::ring::{build_compose_constants, fast_frame_hash, ComposeConstants, CompressedNv12, DelayRing};
use crate::win::preview::GpuDownscaler;
use crate::win::webcam::WebcamCapture;
use crate::win::{
    compile_ps, compile_vs, create_capture_item, create_d3d11_device, create_linear_sampler,
    to_wide,
};
use crate::{emit_json, SharedOut};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows::core::{Interface, PCWSTR};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Direct3D::D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Buffer, ID3D11Device, ID3D11DeviceContext, ID3D11PixelShader, ID3D11RenderTargetView,
    ID3D11SamplerState, ID3D11ShaderResourceView, ID3D11Texture2D, ID3D11VertexShader,
    D3D11_BIND_CONSTANT_BUFFER, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
    D3D11_BUFFER_DESC, D3D11_CPU_ACCESS_WRITE, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_WRITE_DISCARD,
    D3D11_RESOURCE_MISC_GENERATE_MIPS, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
    D3D11_USAGE_DYNAMIC, D3D11_VIEWPORT,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_R8G8_UNORM, DXGI_FORMAT_R8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGIDevice, IDXGIFactory2, IDXGISwapChain1, DXGI_PRESENT, DXGI_SCALING_STRETCH,
    DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_EFFECT_FLIP_DISCARD, DXGI_USAGE_RENDER_TARGET_OUTPUT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
    RegisterClassW, SetWindowPos, ShowWindow, TranslateMessage, HWND_BOTTOM, MSG, PM_REMOVE,
    SWP_NOACTIVATE, SWP_NOSENDCHANGING, SW_SHOWNOACTIVATE, WNDCLASSW, WS_EX_NOACTIVATE, WS_POPUP,
    WS_VISIBLE,
};

pub struct LiveConfig {
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub capture_width: u32,
    pub capture_height: u32,
    pub fps: u32,
    pub delay_ms: u32,
    pub hwnd: Option<String>,
    pub hmonitor: Option<String>,
    pub crop: Option<NormRect>,
    pub webcam: Option<String>,
    pub style: LiveStyle,
}

pub struct LiveSession {
    stop_flag: Arc<AtomicBool>,
    latest_pose: Arc<Mutex<Option<PoseUpdate>>>,
    handle: Option<JoinHandle<()>>,
}

impl LiveSession {
    pub fn start(cfg: LiveConfig, out: SharedOut) -> Result<(Self, usize), String> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop_flag);
        let latest_pose = Arc::new(Mutex::new(None));
        let pose_clone = Arc::clone(&latest_pose);
        let (init_tx, init_rx) = mpsc::sync_channel::<Result<usize, String>>(1);

        let handle = thread::Builder::new()
            .name("zoomies-live".into())
            .spawn(move || {
                run_live_thread(cfg, out, stop_clone, pose_clone, init_tx);
            })
            .map_err(|e| format!("spawn live thread: {e}"))?;

        match init_rx.recv_timeout(Duration::from_secs(6)) {
            Ok(Ok(hwnd_val)) => Ok((
                Self {
                    stop_flag,
                    latest_pose,
                    handle: Some(handle),
                },
                hwnd_val,
            )),
            Ok(Err(e)) => {
                stop_flag.store(true, Ordering::SeqCst);
                let _ = handle.join();
                Err(e)
            }
            Err(_) => {
                stop_flag.store(true, Ordering::SeqCst);
                let _ = handle.join();
                Err("native live window startup timed out".into())
            }
        }
    }

    pub fn set_pose(&self, pose: PoseUpdate) {
        if let Ok(mut guard) = self.latest_pose.lock() {
            *guard = Some(pose);
        }
    }

    pub fn stop(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for LiveSession {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

unsafe fn create_live_window(title: &str, x: i32, y: i32, w: u32, h: u32) -> Result<HWND, String> {
    let class_name = to_wide("ZoomiesLiveNativeWindow");
    let title_w = to_wide(title);
    let hinst: HINSTANCE = GetModuleHandleW(None)
        .map_err(|e| format!("GetModuleHandleW: {e}"))?
        .into();

    let wc = WNDCLASSW {
        lpfnWndProc: Some(wnd_proc),
        hInstance: hinst,
        lpszClassName: PCWSTR(class_name.as_ptr()),
        ..Default::default()
    };
    let _ = RegisterClassW(&wc);

    let hwnd = CreateWindowExW(
        WS_EX_NOACTIVATE,
        PCWSTR(class_name.as_ptr()),
        PCWSTR(title_w.as_ptr()),
        WS_POPUP | WS_VISIBLE,
        x,
        y,
        w as i32,
        h as i32,
        None,
        None,
        hinst,
        None,
    )
    .map_err(|e| format!("CreateWindowExW: {e}"))?;

    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    let _ = SetWindowPos(
        hwnd,
        HWND_BOTTOM,
        x,
        y,
        w as i32,
        h as i32,
        SWP_NOACTIVATE | SWP_NOSENDCHANGING,
    );
    Ok(hwnd)
}

/// GPU uploader that turns an NV12 frame into a single BGRA texture (with optional mipmaps).
struct Nv12TextureSlot {
    width: u32,
    height: u32,
    y_tex: ID3D11Texture2D,
    y_srv: ID3D11ShaderResourceView,
    uv_tex: ID3D11Texture2D,
    uv_srv: ID3D11ShaderResourceView,
    _bgra_tex: ID3D11Texture2D,
    bgra_rtv: ID3D11RenderTargetView,
    bgra_srv: ID3D11ShaderResourceView,
    mipmaps: bool,
}

impl Nv12TextureSlot {
    fn new(device: &ID3D11Device, width: u32, height: u32, mipmaps: bool) -> Result<Self, String> {
        let width = (width & !1).max(2);
        let height = (height & !1).max(2);
        unsafe {
            let mk_plane = |w: u32, h: u32, fmt| -> Result<(ID3D11Texture2D, ID3D11ShaderResourceView), String> {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: w,
                    Height: h,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: fmt,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DYNAMIC,
                    BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                    CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                    ..Default::default()
                };
                let mut tex = None;
                device
                    .CreateTexture2D(&desc, None, Some(&mut tex))
                    .map_err(|e| format!("CreateTexture2D(nv12 plane): {e}"))?;
                let tex = tex.ok_or("nv12 plane null")?;
                let mut srv = None;
                device
                    .CreateShaderResourceView(&tex, None, Some(&mut srv))
                    .map_err(|e| format!("CreateShaderResourceView(nv12): {e}"))?;
                Ok((tex, srv.ok_or("nv12 srv null")?))
            };
            let (y_tex, y_srv) = mk_plane(width, height, DXGI_FORMAT_R8_UNORM)?;
            let (uv_tex, uv_srv) = mk_plane(width / 2, height / 2, DXGI_FORMAT_R8G8_UNORM)?;

            let bgra_desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: if mipmaps { 0 } else { 1 },
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
                MiscFlags: if mipmaps {
                    D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32
                } else {
                    0
                },
                ..Default::default()
            };
            let mut bgra_tex = None;
            device
                .CreateTexture2D(&bgra_desc, None, Some(&mut bgra_tex))
                .map_err(|e| format!("CreateTexture2D(bgra slot): {e}"))?;
            let bgra_tex = bgra_tex.ok_or("bgra slot null")?;
            let mut bgra_rtv = None;
            device
                .CreateRenderTargetView(&bgra_tex, None, Some(&mut bgra_rtv))
                .map_err(|e| format!("CreateRenderTargetView(bgra slot): {e}"))?;
            let mut bgra_srv = None;
            device
                .CreateShaderResourceView(&bgra_tex, None, Some(&mut bgra_srv))
                .map_err(|e| format!("CreateShaderResourceView(bgra slot): {e}"))?;

            Ok(Self {
                width,
                height,
                y_tex,
                y_srv,
                uv_tex,
                uv_srv,
                _bgra_tex: bgra_tex,
                bgra_rtv: bgra_rtv.ok_or("bgra rtv null")?,
                bgra_srv: bgra_srv.ok_or("bgra srv null")?,
                mipmaps,
            })
        }
    }

    fn upload(
        &self,
        ctx: &ID3D11DeviceContext,
        vs: &ID3D11VertexShader,
        ps_nv12: &ID3D11PixelShader,
        sampler: &ID3D11SamplerState,
        nv12: &[u8],
        gen_mips: bool,
    ) -> Result<(), String> {
        let w = self.width as usize;
        let h = self.height as usize;
        let y_len = w * h;
        if nv12.len() < y_len + y_len / 2 {
            return Err("nv12 buffer too short".into());
        }
        unsafe {
            // Upload Y plane
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&self.y_tex, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
                .map_err(|e| format!("Map(y): {e}"))?;
            let dst = std::slice::from_raw_parts_mut(mapped.pData as *mut u8, (mapped.RowPitch as usize) * h);
            for row in 0..h {
                let s = row * w;
                let d = row * (mapped.RowPitch as usize);
                dst[d..d + w].copy_from_slice(&nv12[s..s + w]);
            }
            ctx.Unmap(&self.y_tex, 0);

            // Upload UV plane
            let mut mapped_uv = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&self.uv_tex, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped_uv))
                .map_err(|e| format!("Map(uv): {e}"))?;
            let uv_h = h / 2;
            let dst_uv = std::slice::from_raw_parts_mut(
                mapped_uv.pData as *mut u8,
                (mapped_uv.RowPitch as usize) * uv_h,
            );
            for row in 0..uv_h {
                let s = y_len + row * w;
                let d = row * (mapped_uv.RowPitch as usize);
                dst_uv[d..d + w].copy_from_slice(&nv12[s..s + w]);
            }
            ctx.Unmap(&self.uv_tex, 0);

            // GPU YUV -> BGRA conversion
            let vp = D3D11_VIEWPORT {
                TopLeftX: 0.0,
                TopLeftY: 0.0,
                Width: self.width as f32,
                Height: self.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            };
            ctx.RSSetViewports(Some(&[vp]));
            ctx.OMSetRenderTargets(Some(&[Some(self.bgra_rtv.clone())]), None);
            ctx.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            ctx.VSSetShader(vs, None);
            ctx.PSSetShader(ps_nv12, None);
            ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
            ctx.PSSetShaderResources(0, Some(&[Some(self.y_srv.clone()), Some(self.uv_srv.clone())]));
            ctx.Draw(3, 0);
            ctx.PSSetShaderResources(0, Some(&[None, None]));
            ctx.OMSetRenderTargets(None, None);

            if self.mipmaps && gen_mips {
                ctx.GenerateMips(&self.bgra_srv);
            }
            Ok(())
        }
    }
}

fn run_live_thread(
    cfg: LiveConfig,
    out: SharedOut,
    stop: Arc<AtomicBool>,
    latest_pose: Arc<Mutex<Option<PoseUpdate>>>,
    init_tx: mpsc::SyncSender<Result<usize, String>>,
) {
    let ro_ok = unsafe { RoInitialize(RO_INIT_MULTITHREADED).is_ok() };
    let err = run_live_inner(cfg, &out, &stop, &latest_pose, init_tx);
    if let Err(msg) = err {
        if !stop.load(Ordering::Relaxed) {
            emit_json(
                &out,
                &OutMessage::Event {
                    event: "live-failed".into(),
                    id: None,
                    reason: None,
                    fps: None,
                    level: None,
                    width: None,
                    height: None,
                    message: Some(msg),
                },
            );
        }
    }
    if ro_ok {
        unsafe { RoUninitialize() };
    }
}

fn run_live_inner(
    cfg: LiveConfig,
    out: &SharedOut,
    stop: &Arc<AtomicBool>,
    latest_pose: &Arc<Mutex<Option<PoseUpdate>>>,
    init_tx: mpsc::SyncSender<Result<usize, String>>,
) -> Result<(), String> {
    let cap_w = (cfg.capture_width & !1).max(2);
    let cap_h = (cfg.capture_height & !1).max(2);
    let out_w = (cfg.width & !1).max(2);
    let out_h = (cfg.height & !1).max(2);
    let fps = cfg.fps.clamp(15, 120);

    let setup = (|| -> Result<_, String> {
        let (device, context, winrt_dev) = create_d3d11_device()?;
        let hwnd = unsafe { create_live_window(&cfg.title, cfg.x, cfg.y, out_w, out_h)? };

        let swap_chain: IDXGISwapChain1 = unsafe {
            let dxgi_dev: IDXGIDevice = device.cast().map_err(|e| format!("cast IDXGIDevice: {e}"))?;
            let adapter = dxgi_dev.GetAdapter().map_err(|e| format!("GetAdapter: {e}"))?;
            let factory: IDXGIFactory2 = adapter
                .GetParent()
                .map_err(|e| format!("GetParent(IDXGIFactory2): {e}"))?;
            let desc = DXGI_SWAP_CHAIN_DESC1 {
                Width: out_w,
                Height: out_h,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                BufferCount: 2,
                Scaling: DXGI_SCALING_STRETCH,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                ..Default::default()
            };
            factory
                .CreateSwapChainForHwnd(&device, hwnd, &desc, None, None)
                .map_err(|e| format!("CreateSwapChainForHwnd: {e}"))?
        };

        let back_rtv: ID3D11RenderTargetView = unsafe {
            let back: ID3D11Texture2D = swap_chain
                .GetBuffer(0)
                .map_err(|e| format!("swap_chain.GetBuffer: {e}"))?;
            let mut rtv = None;
            device
                .CreateRenderTargetView(&back, None, Some(&mut rtv))
                .map_err(|e| format!("CreateRenderTargetView(back): {e}"))?;
            rtv.ok_or("back rtv null")?
        };

        let vs = compile_vs(&device, "VSMain")?;
        let ps_nv12 = compile_ps(&device, "PSNv12ToBgra")?;
        let ps_compose = compile_ps(&device, "PSCompose")?;
        let sampler = create_linear_sampler(&device)?;

        let cb: ID3D11Buffer = unsafe {
            let desc = D3D11_BUFFER_DESC {
                ByteWidth: size_of::<ComposeConstants>() as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                ..Default::default()
            };
            let mut buf = None;
            device
                .CreateBuffer(&desc, None, Some(&mut buf))
                .map_err(|e| format!("CreateBuffer(compose): {e}"))?;
            buf.ok_or("compose cb null")?
        };

        let need_mips = cfg.style.backdrop_mode == 3 || cap_w > out_w;
        let screen_slot = Nv12TextureSlot::new(&device, cap_w, cap_h, need_mips)?;
        let downscaler = GpuDownscaler::new(device.clone(), context.clone(), cap_w, cap_h, cfg.crop)?;

        // WGC capture with cursor disabled (Zoomies draws its own smooth pointer)
        let item = create_capture_item(cfg.hwnd.as_deref(), cfg.hmonitor.as_deref())?;
        let size = item.Size().map_err(|e| format!("item.Size: {e}"))?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &winrt_dev,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )
        .map_err(|e| format!("CreateFreeThreaded(live): {e}"))?;
        let session = pool
            .CreateCaptureSession(&item)
            .map_err(|e| format!("CreateCaptureSession(live): {e}"))?;
        let _ = session.SetIsCursorCaptureEnabled(false);
        let _ = session.SetIsBorderRequired(false);

        let closed_flag = Arc::new(AtomicBool::new(false));
        let closed_cb = Arc::clone(&closed_flag);
        let closed_token = item
            .Closed(&TypedEventHandler::<GraphicsCaptureItem, _>::new(
                move |_, _| {
                    closed_cb.store(true, Ordering::SeqCst);
                    Ok(())
                },
            ))
            .map_err(|e| format!("item.Closed: {e}"))?;
        session
            .StartCapture()
            .map_err(|e| format!("StartCapture(live): {e}"))?;

        Ok((
            device,
            context,
            winrt_dev,
            hwnd,
            swap_chain,
            back_rtv,
            vs,
            ps_nv12,
            ps_compose,
            sampler,
            cb,
            screen_slot,
            downscaler,
            item,
            pool,
            session,
            closed_flag,
            size,
            closed_token,
        ))
    })();

    let (
        device,
        context,
        winrt_dev,
        hwnd,
        swap_chain,
        back_rtv,
        vs,
        ps_nv12,
        ps_compose,
        sampler,
        cb,
        screen_slot,
        downscaler,
        item,
        pool,
        session,
        closed_flag,
        mut pool_size,
        closed_token,
    ) = match setup {
        Ok(v) => {
            let hwnd_val = v.3 .0 as usize;
            let _ = init_tx.send(Ok(hwnd_val));
            v
        }
        Err(e) => {
            let _ = init_tx.send(Err(e));
            return Ok(());
        }
    };

    let clock_start = Instant::now();
    let webcam = cfg
        .webcam
        .clone()
        .map(|dev| WebcamCapture::start(dev, clock_start, Arc::clone(out)));
    let mut webcam_slot: Option<Nv12TextureSlot> = None;

    // 1-second delay ring (up to 64 unique frames = ~10-35 MB LZ4-compressed NV12)
    let mut screen_ring: DelayRing<CompressedNv12> = DelayRing::new(64);
    let mut cap_nv12 = vec![0u8; (cap_w as usize) * (cap_h as usize) * 3 / 2];
    let mut scratch_screen_nv12 = Vec::new();
    let mut scratch_cam_nv12 = Vec::new();
    let mut last_cap_hash: Option<u64> = None;
    let mut uploaded_screen_seq: u64 = 0;
    let mut uploaded_cam_seq: u64 = 0;
    let mut has_webcam_frame = false;

    let frame_period = Duration::from_secs_f64(1.0 / fps as f64);
    // Compensate ~45 ms of WGC capture + DXGI flip-model DWM presentation latency
    // so glass-to-glass OBS delay lands right on 1.00 s.
    let delay_sec = (cfg.delay_ms.saturating_sub(45) as f64) / 1000.0;
    let mut fps_ticks: u32 = 0;
    let mut fps_since = Instant::now();
    let mut end_error: Option<String> = None;

    while !stop.load(Ordering::Relaxed) {
        let tick_start = Instant::now();

        // Pump Win32 messages so OBS capture stays healthy
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, hwnd, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }

        if closed_flag.load(Ordering::Relaxed) {
            end_error = Some("What you were showing was closed.".into());
            break;
        }

        // Ingest latest captured screen frame into the 1-second LZ4 NV12 delay ring
        let mut latest_wgc = None;
        while let Ok(f) = pool.TryGetNextFrame() {
            latest_wgc = Some(f);
        }
        if let Some(frame) = latest_wgc {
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
            if let Ok(surface) = frame.Surface() {
                if let Ok(access) = surface.cast::<IDirect3DDxgiInterfaceAccess>() {
                    if let Ok(tex) = unsafe { access.GetInterface::<ID3D11Texture2D>() } {
                        if downscaler.downscale_to_nv12(&tex, &mut cap_nv12).is_ok() {
                            let h = fast_frame_hash(&cap_nv12);
                            if last_cap_hash != Some(h) {
                                last_cap_hash = Some(h);
                                let now_t = clock_start.elapsed().as_secs_f64();
                                screen_ring.push(
                                    now_t,
                                    CompressedNv12::compress(cap_w, cap_h, &cap_nv12, h),
                                );
                            }
                        }
                    }
                }
            }
        }

        let target_t = (clock_start.elapsed().as_secs_f64() - delay_sec).max(0.0);

        // Upload delayed screen frame only when seq advances
        if let Some(entry) = screen_ring.at_or_earliest(target_t) {
            if entry.seq != uploaded_screen_seq {
                if entry.value.decompress_into(&mut scratch_screen_nv12).is_ok() {
                    let need_mips = cfg.style.backdrop_mode == 3 || cap_w > out_w;
                    if screen_slot
                        .upload(
                            &context,
                            &vs,
                            &ps_nv12,
                            &sampler,
                            &scratch_screen_nv12,
                            need_mips,
                        )
                        .is_ok()
                    {
                        uploaded_screen_seq = entry.seq;
                    }
                }
            }
        }

        // Upload delayed webcam frame only when seq advances
        if let Some(ref wc) = webcam {
            if let Ok(mut guard) = wc.ring.lock() {
                if let Some(entry) = guard.at_or_earliest(target_t) {
                    if entry.seq != uploaded_cam_seq {
                        let cw = entry.value.width;
                        let ch = entry.value.height;
                        let need_new = webcam_slot
                            .as_ref()
                            .map(|s| s.width != cw || s.height != ch)
                            .unwrap_or(true);
                        if need_new {
                            webcam_slot = Nv12TextureSlot::new(&device, cw, ch, false).ok();
                        }
                        if let Some(ref slot) = webcam_slot {
                            if entry.value.decompress_into(&mut scratch_cam_nv12).is_ok()
                                && slot
                                    .upload(
                                        &context,
                                        &vs,
                                        &ps_nv12,
                                        &sampler,
                                        &scratch_cam_nv12,
                                        false,
                                    )
                                    .is_ok()
                            {
                                uploaded_cam_seq = entry.seq;
                                has_webcam_frame = true;
                            }
                        }
                    }
                }
            }
        }

        // Composite frame with latest TypeScript pose
        let pose_opt = latest_pose.lock().ok().and_then(|g| g.clone());
        let mut presented = false;
        if uploaded_screen_seq > 0 {
            if let Some(ref pose) = pose_opt {
                let constants = build_compose_constants(
                    out_w,
                    out_h,
                    cap_w,
                    cap_h,
                    &cfg.style,
                    pose,
                    has_webcam_frame && webcam_slot.is_some(),
                );
                unsafe {
                    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                    if context
                        .Map(&cb, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
                        .is_ok()
                    {
                        std::ptr::copy_nonoverlapping(
                            &constants as *const ComposeConstants as *const u8,
                            mapped.pData as *mut u8,
                            size_of::<ComposeConstants>(),
                        );
                        context.Unmap(&cb, 0);
                    }

                    let vp = D3D11_VIEWPORT {
                        TopLeftX: 0.0,
                        TopLeftY: 0.0,
                        Width: out_w as f32,
                        Height: out_h as f32,
                        MinDepth: 0.0,
                        MaxDepth: 1.0,
                    };
                    context.RSSetViewports(Some(&[vp]));
                    context.OMSetRenderTargets(Some(&[Some(back_rtv.clone())]), None);
                    context.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                    context.VSSetShader(&vs, None);
                    context.PSSetShader(&ps_compose, None);
                    context.PSSetConstantBuffers(0, Some(&[Some(cb.clone())]));
                    context.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                    let cam_srv = webcam_slot
                        .as_ref()
                        .map(|s| s.bgra_srv.clone())
                        .unwrap_or_else(|| screen_slot.bgra_srv.clone());
                    context.PSSetShaderResources(
                        0,
                        Some(&[Some(screen_slot.bgra_srv.clone()), Some(cam_srv)]),
                    );
                    context.Draw(3, 0);
                    context.PSSetShaderResources(0, Some(&[None, None]));
                    context.OMSetRenderTargets(None, None);
                    if swap_chain.Present(1, DXGI_PRESENT(0)).is_ok() {
                        presented = true;
                    }
                }
            }
        }

        fps_ticks += 1;
        if fps_since.elapsed() >= Duration::from_secs(1) {
            emit_json(
                out,
                &OutMessage::Event {
                    event: "live-fps".into(),
                    id: None,
                    reason: None,
                    fps: Some(fps_ticks),
                    level: None,
                    width: None,
                    height: None,
                    message: None,
                },
            );
            fps_ticks = 0;
            fps_since = Instant::now();
        }

        // Present(1) already waits for VSync; sleeping after it with Windows' 15.6 ms timer tick
        // can overshoot by a full frame and drop 60 fps down to ~52 fps.
        if !presented {
            let elapsed = tick_start.elapsed();
            if elapsed < frame_period {
                thread::sleep(frame_period - elapsed);
            }
        }
    }

    if let Some(wc) = webcam {
        wc.stop();
    }
    let _ = item.RemoveClosed(closed_token);
    let _ = session.Close();
    let _ = pool.Close();
    unsafe {
        context.ClearState();
        context.Flush();
        let _ = DestroyWindow(hwnd);
    }

    if let Some(err) = end_error {
        Err(err)
    } else {
        Ok(())
    }
}
