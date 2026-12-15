// Tauri commands around the USB Audio Class driver (src/usbcore.rs). The Android side
// (MainActivity's UsbAudioBridge) asks for permission, opens the mixer and hands its file descriptor
// and raw descriptors to the web view, which calls these commands. On other platforms the commands
// answer with an error (desktop audio interfaces go through the system audio instead).

use crate::usbcore::{self, Capture, DeviceInfo, StreamAlt};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Usb {
    fd: i32,
    info: Option<DeviceInfo>,
    input: Option<StreamAlt>,
    cap: Option<Capture>,
    last_dir: Option<PathBuf>,
    last: Option<(usize, u32, u64, u64)>, // channels, rate, frames, mark of the finished capture
    recording: bool,
}

static USB: Mutex<Option<Usb>> = Mutex::new(None);
fn log() -> Arc<Mutex<Vec<String>>> {
    static L: std::sync::OnceLock<Arc<Mutex<Vec<String>>>> = std::sync::OnceLock::new();
    L.get_or_init(|| Arc::new(Mutex::new(Vec::new()))).clone()
}
fn note(s: String) { if let Ok(mut l) = log().lock() { l.push(s); let n = l.len(); if n > 400 { l.drain(0..n - 400); } } }

/// Reads the mixer's descriptors and asks it for its sample rates.
#[tauri::command]
pub fn usb_probe(fd: i32, desc: Vec<u8>) -> Result<Value, String> {
    let mut g = USB.lock().map_err(|e| e.to_string())?;
    if let Some(u) = g.as_mut() { if let (Some(c), Some(a)) = (u.cap.as_mut(), u.input.clone()) { let _ = c.stop(u.fd, &a); u.cap = None; } }
    let info = usbcore::parse_descriptors(&desc);
    note(format!("probe: fd {fd}, {} bytes of descriptors, UAC{}, vendor {:04x} product {:04x}, {} streaming settings", desc.len(), info.uac, info.vendor, info.product, info.alts.len()));
    for a in &info.alts { note(format!("  iface {} alt {}: {} {} ch, {} B/{} bit, ep {:#04x} attr {:#04x} max {} int {}", a.iface, a.alt, if a.is_in { "IN" } else { "OUT" }, a.channels, a.subslot, a.bits, a.ep, a.ep_attr, a.max_packet, a.interval)); }
    let input = info.best_input().cloned();
    let output = info.best_output().cloned();
    let (rates, rate) = match &input { Some(a) if fd > 0 => (usbcore::sample_rates(fd, &info, a), usbcore::current_rate(fd, &info, a)), _ => (vec![], 0) };
    let speed = if fd > 0 { usbcore::speed(fd) } else { 0 };
    note(format!("rates {:?}, current {rate}, speed {speed}", rates));
    let v = json!({
        "uac": info.uac, "vendor": info.vendor, "product": info.product, "speed": speed,
        "inputs": input.as_ref().map(|a| a.channels).unwrap_or(0), "outputs": output.as_ref().map(|a| a.channels).unwrap_or(0),
        "bits": input.as_ref().map(|a| a.bits).unwrap_or(0), "rates": rates, "rate": rate,
    });
    *g = Some(Usb { fd, info: Some(info), input, ..Default::default() });
    Ok(v)
}

/// Starts the input stream. `record`: every channel goes to its own file in `dir`; otherwise only the meters run.
/// A running stream is restarted when the mode changes.
#[tauri::command]
pub fn usb_start(rate: u32, dir: String, record: bool) -> Result<Value, String> {
    let mut g = USB.lock().map_err(|e| e.to_string())?;
    let u = g.as_mut().ok_or("No USB mixer is open")?;
    if let Some(c) = u.cap.as_ref() {
        if c.running() && u.recording == record { return Ok(json!({ "channels": c.channels, "rate": c.rate })); }
    }
    if let (Some(mut c), Some(a)) = (u.cap.take(), u.input.clone()) { let _ = c.stop(u.fd, &a); }
    let info = u.info.clone().ok_or("No USB mixer is open")?;
    let a = u.input.clone().ok_or("This USB device has no audio inputs")?;
    let path = PathBuf::from(dir).join("usbrec");
    if record { let _ = std::fs::remove_dir_all(&path); }
    let cap = Capture::start(u.fd, &info, &a, if rate > 0 { rate } else { 48000 }, path.clone(), record, log()).map_err(|e| { note(format!("start failed: {e}")); e })?;
    let v = json!({ "channels": cap.channels, "rate": cap.rate });
    if record { u.last_dir = Some(path); }
    u.recording = record;
    u.cap = Some(cap);
    Ok(v)
}

/// Remembers "now" in the stream (the moment the song starts playing), as a frame count.
#[tauri::command]
pub fn usb_mark() -> u64 {
    let mut g = match USB.lock() { Ok(g) => g, Err(_) => return 0 };
    match g.as_mut().and_then(|u| u.cap.as_mut()) { Some(c) => { c.mark = c.frames.load(std::sync::atomic::Ordering::Relaxed); c.mark } None => 0 }
}

#[tauri::command]
pub fn usb_stop() -> Result<Value, String> {
    let mut g = USB.lock().map_err(|e| e.to_string())?;
    let u = g.as_mut().ok_or("No USB mixer is open")?;
    let Some(mut c) = u.cap.take() else { return Err("Not recording".into()) };
    let a = u.input.clone().unwrap_or_default();
    let r = c.stop(u.fd, &a);
    let (frames, errs) = (c.frames.load(std::sync::atomic::Ordering::Relaxed), c.errors.load(std::sync::atomic::Ordering::Relaxed));
    note(format!("stopped: {frames} frames, {errs} packet errors{}", r.as_ref().err().map(|e| format!(", {e}")).unwrap_or_default()));
    u.last = Some((c.channels, c.rate, frames, c.mark));
    u.recording = false;
    r?;
    Ok(json!({ "channels": c.channels, "rate": c.rate, "frames": frames, "mark": c.mark, "errors": errs }))
}

/// Live state for the meters: peak of every channel since the last call.
#[tauri::command]
pub fn usb_levels() -> Value {
    let g = match USB.lock() { Ok(g) => g, Err(_) => return json!({}) };
    match g.as_ref().and_then(|u| u.cap.as_ref()) {
        Some(c) => json!({ "running": c.running(), "frames": c.frames.load(std::sync::atomic::Ordering::Relaxed), "errors": c.errors.load(std::sync::atomic::Ordering::Relaxed), "peaks": c.take_peaks(), "rate": c.rate }),
        None => json!({ "running": false }),
    }
}

/// One channel of the last recording as raw little-endian f32 samples.
#[tauri::command]
pub fn usb_read(ch: u32, start: u64, frames: u64) -> Result<tauri::ipc::Response, String> {
    let g = USB.lock().map_err(|e| e.to_string())?;
    let dir = g.as_ref().and_then(|u| u.last_dir.clone()).ok_or("Nothing recorded")?;
    drop(g);
    usbcore::read_channel(&dir, ch as usize, start, frames).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn usb_log() -> Vec<String> { log().lock().map(|l| l.clone()).unwrap_or_default() }

#[tauri::command]
pub fn usb_close() {
    if let Ok(mut g) = USB.lock() {
        if let Some(u) = g.as_mut() { if let (Some(mut c), Some(a)) = (u.cap.take(), u.input.clone()) { let _ = c.stop(u.fd, &a); } }
        *g = None;
    }
    note("closed".into());
}
