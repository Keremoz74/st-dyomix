// User-space USB Audio Class driver (UAC 1.0 and 2.0) for Android.
//
// Android's audio system and the web view give apps at most two input channels, so digital mixers
// (Behringer XR18 / X32 / Wing, Midas M32 / MR18, Allen & Heath, Soundcraft Ui24R, PreSonus …)
// would lose most of their channels. Like the Linux kernel's snd-usb-audio, this driver talks to the
// device directly: the Java side gets the user's permission, opens the device and claims its audio
// interfaces (detaching the kernel driver); this side parses the descriptors, sets the sample rate and
// streams every channel with isochronous URBs through the usbdevfs ioctls on that file descriptor.
//
// Std only (no crates), so it compiles and is unit-tested on any platform; the ioctls run on Linux/Android.

use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

// ---------------------------------------------------------------- descriptors

#[derive(Debug, Clone, Default)]
pub struct StreamAlt {
    pub iface: u8,
    pub alt: u8,
    pub is_in: bool,
    pub channels: u8,
    pub subslot: u8,   // bytes per sample in the stream (2, 3 or 4)
    pub bits: u8,      // valid bits
    pub ep: u8,        // endpoint address
    pub ep_attr: u8,
    pub max_packet: u32, // bytes per (micro)frame incl. extra transactions
    pub interval: u8,
    pub rates: Vec<u32>, // UAC1: rates from the format descriptor
    pub terminal_link: u8,
    pub format_ok: bool, // PCM type I
}

#[derive(Debug, Clone, Default)]
pub struct DeviceInfo {
    pub uac: u8, // 1 or 2
    pub ac_iface: u8,
    pub clocks: Vec<u8>,
    pub terminal_clock: Vec<(u8, u8)>, // (terminal id, clock id) for UAC2
    pub alts: Vec<StreamAlt>,
    pub vendor: u16,
    pub product: u16,
}

impl DeviceInfo {
    /// The input (capture) setting with the most channels.
    pub fn best_input(&self) -> Option<&StreamAlt> { self.best(true) }
    pub fn best_output(&self) -> Option<&StreamAlt> { self.best(false) }
    fn best(&self, input: bool) -> Option<&StreamAlt> {
        self.alts.iter().filter(|a| a.is_in == input && a.channels > 0 && a.ep != 0 && a.format_ok && a.ep_attr & 3 == 1)
            .max_by_key(|a| (a.channels as u32) * 100 + if a.subslot >= 3 { 10 } else { 0 } + a.bits as u32 / 8)
    }
    /// Clock source feeding a streaming interface (UAC2).
    pub fn clock_for(&self, a: &StreamAlt) -> Option<u8> {
        self.terminal_clock.iter().find(|(t, _)| *t == a.terminal_link).map(|(_, c)| *c)
            .filter(|c| self.clocks.contains(c)).or_else(|| self.clocks.first().copied())
    }
}

/// Parses the raw descriptors (device + configuration) as returned by UsbDeviceConnection.getRawDescriptors().
pub fn parse_descriptors(raw: &[u8]) -> DeviceInfo {
    let mut d = DeviceInfo::default();
    let mut i = 0usize;
    let mut cur_iface: (u8, u8, u8, u8) = (0, 0, 0, 0); // number, alt, class, subclass
    let mut alt: Option<StreamAlt> = None;
    let flush = |alt: &mut Option<StreamAlt>, d: &mut DeviceInfo| { if let Some(a) = alt.take() { d.alts.push(a); } };
    while i + 2 <= raw.len() {
        let len = raw[i] as usize;
        if len < 2 || i + len > raw.len() { break; }
        let b = &raw[i..i + len];
        match b[1] {
            1 if len >= 12 => { d.vendor = u16::from_le_bytes([b[8], b[9]]); d.product = u16::from_le_bytes([b[10], b[11]]); }
            4 if len >= 9 => { // interface
                flush(&mut alt, &mut d);
                cur_iface = (b[2], b[3], b[5], b[6]);
                if cur_iface.2 == 1 && cur_iface.3 == 2 {
                    alt = Some(StreamAlt { iface: b[2], alt: b[3], ..Default::default() });
                }
            }
            0x24 if cur_iface.2 == 1 && cur_iface.3 == 1 && len >= 3 => { // class-specific Audio Control
                match b[2] {
                    0x01 if len >= 5 => { let adc = u16::from_le_bytes([b[3], b[4]]); d.uac = if adc >= 0x0200 { 2 } else { 1 }; d.ac_iface = cur_iface.0; }
                    0x0A if len >= 4 && d.uac == 2 => d.clocks.push(b[3]),               // clock source
                    0x02 if len >= 8 && d.uac == 2 => d.terminal_clock.push((b[3], b[7])), // input terminal
                    0x03 if len >= 9 && d.uac == 2 => d.terminal_clock.push((b[3], b[8])), // output terminal
                    _ => {}
                }
            }
            0x24 if cur_iface.2 == 1 && cur_iface.3 == 2 && len >= 3 => { // class-specific Audio Streaming
                if let Some(a) = alt.as_mut() {
                    match b[2] {
                        0x01 => {
                            a.terminal_link = b[3];
                            if d.uac == 2 && len >= 11 { a.channels = b[10]; let fmt = u32::from_le_bytes([b[6], b[7], b[8], b[9]]); a.format_ok = b[5] == 1 && (fmt & 1) == 1; }
                            else if len >= 7 { let tag = u16::from_le_bytes([b[5], b[6]]); a.format_ok = tag == 1; }
                        }
                        0x02 if len >= 6 => {
                            if d.uac == 2 { a.subslot = b[4]; a.bits = b[5]; }
                            else if len >= 8 {
                                a.channels = b[4]; a.subslot = b[5]; a.bits = b[6];
                                let n = b[7] as usize;
                                if n == 0 && len >= 14 { a.rates = vec![u24(&b[8..]), u24(&b[11..])]; }
                                else { for k in 0..n { if 8 + 3 * k + 3 <= len { a.rates.push(u24(&b[8 + 3 * k..])); } } }
                            }
                        }
                        _ => {}
                    }
                }
            }
            5 if len >= 7 => { // endpoint
                if let Some(a) = alt.as_mut() {
                    let attr = b[3];
                    let usage = (attr >> 4) & 3;
                    if attr & 3 == 1 && usage != 1 && a.ep == 0 { // isochronous data endpoint (not feedback)
                        let mp = u16::from_le_bytes([b[4], b[5]]) as u32;
                        a.ep = b[2]; a.ep_attr = attr; a.is_in = b[2] & 0x80 != 0;
                        a.max_packet = (mp & 0x7ff) * (1 + ((mp >> 11) & 3));
                        a.interval = b[6];
                    }
                }
            }
            _ => {}
        }
        i += len;
    }
    flush(&mut alt, &mut d);
    if d.uac == 0 { d.uac = 1; }
    d
}
fn u24(b: &[u8]) -> u32 { b[0] as u32 | (b[1] as u32) << 8 | (b[2] as u32) << 16 }

// ---------------------------------------------------------------- usbdevfs

#[cfg(target_os = "android")]
type Req = i32;
#[cfg(target_os = "linux")]
type Req = u64;
#[cfg(any(target_os = "android", target_os = "linux"))]
extern "C" { fn ioctl(fd: i32, req: Req, ...) -> i32; }

const fn ioc(dir: u32, nr: u32, size: u32) -> u32 { (dir << 30) | (size << 16) | ((b'U' as u32) << 8) | nr }
const USBDEVFS_CONTROL: u32 = ioc(3, 0, std::mem::size_of::<CtrlTransfer>() as u32);
const USBDEVFS_SETINTERFACE: u32 = ioc(2, 4, 8);
const USBDEVFS_SUBMITURB: u32 = ioc(2, 10, std::mem::size_of::<Urb>() as u32);
const USBDEVFS_DISCARDURB: u32 = ioc(0, 11, 0);
const USBDEVFS_REAPURBNDELAY: u32 = ioc(1, 13, std::mem::size_of::<usize>() as u32);
const USBDEVFS_GET_SPEED: u32 = ioc(0, 31, 0);

#[repr(C)]
struct CtrlTransfer { req_type: u8, request: u8, value: u16, index: u16, length: u16, timeout: u32, data: *mut u8 }
#[repr(C)]
struct SetIface { iface: u32, alt: u32 }
#[repr(C)]
#[derive(Clone, Copy)]
struct IsoDesc { length: u32, actual_length: u32, status: u32 }
#[repr(C)]
struct Urb {
    typ: u8, endpoint: u8, status: i32, flags: u32, buffer: *mut u8, buffer_length: i32, actual_length: i32,
    start_frame: i32, number_of_packets: i32, error_count: i32, signr: u32, usercontext: usize,
}

#[cfg(any(target_os = "android", target_os = "linux"))]
fn io(fd: i32, req: u32, arg: *mut u8) -> std::io::Result<i32> {
    let r = unsafe { ioctl(fd, req as Req, arg) };
    if r < 0 { Err(std::io::Error::last_os_error()) } else { Ok(r) }
}
/// usbdevfs exists only on Linux / Android; elsewhere the mixer is used through the system's audio.
#[cfg(not(any(target_os = "android", target_os = "linux")))]
fn io(_fd: i32, _req: u32, _arg: *mut u8) -> std::io::Result<i32> { Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "USB audio driver runs on Android only")) }

pub fn control(fd: i32, req_type: u8, request: u8, value: u16, index: u16, data: &mut [u8]) -> std::io::Result<usize> {
    let mut c = CtrlTransfer { req_type, request, value, index, length: data.len() as u16, timeout: 1000, data: data.as_mut_ptr() };
    io(fd, USBDEVFS_CONTROL, &mut c as *mut _ as *mut u8).map(|n| n as usize)
}
pub fn set_interface(fd: i32, iface: u8, alt: u8) -> std::io::Result<()> {
    let mut s = SetIface { iface: iface as u32, alt: alt as u32 };
    io(fd, USBDEVFS_SETINTERFACE, &mut s as *mut _ as *mut u8).map(|_| ())
}
/// 1 low, 2 full, 3 high, 4 wireless, 5 super, 6 super+ (0 unknown)
pub fn speed(fd: i32) -> i32 { io(fd, USBDEVFS_GET_SPEED, std::ptr::null_mut()).unwrap_or(0) }

/// Sample rates the device offers (UAC2 asks the clock; UAC1 lists them in the format descriptor).
pub fn sample_rates(fd: i32, d: &DeviceInfo, a: &StreamAlt) -> Vec<u32> {
    if d.uac == 1 { return a.rates.clone(); }
    let Some(clk) = d.clock_for(a) else { return vec![] };
    let idx = (clk as u16) << 8 | d.ac_iface as u16;
    let mut n = [0u8; 2];
    if control(fd, 0xA1, 0x02, 0x0100, idx, &mut n).is_err() { return vec![]; }
    let count = u16::from_le_bytes(n) as usize;
    let mut buf = vec![0u8; 2 + 12 * count.min(64)];
    let Ok(got) = control(fd, 0xA1, 0x02, 0x0100, idx, &mut buf) else { return vec![] };
    let mut out = vec![];
    for k in 0..count.min(64) {
        let o = 2 + 12 * k; if o + 12 > got { break; }
        let r = |p: usize| u32::from_le_bytes([buf[p], buf[p + 1], buf[p + 2], buf[p + 3]]);
        let (lo, hi, res) = (r(o), r(o + 4), r(o + 8));
        if res == 0 || lo == hi { out.push(lo); } else { for f in [44100u32, 48000, 88200, 96000, 176400, 192000] { if f >= lo && f <= hi { out.push(f); } } }
    }
    out.sort(); out.dedup();
    out
}
pub fn current_rate(fd: i32, d: &DeviceInfo, a: &StreamAlt) -> u32 {
    if d.uac == 1 { return a.rates.first().copied().unwrap_or(48000); }
    let Some(clk) = d.clock_for(a) else { return 0 };
    let mut b = [0u8; 4];
    match control(fd, 0xA1, 0x01, 0x0100, (clk as u16) << 8 | d.ac_iface as u16, &mut b) { Ok(4) => u32::from_le_bytes(b), _ => 0 }
}
pub fn set_rate(fd: i32, d: &DeviceInfo, a: &StreamAlt, rate: u32) -> std::io::Result<()> {
    if d.uac == 2 {
        let Some(clk) = d.clock_for(a) else { return Ok(()) };
        let mut b = rate.to_le_bytes();
        control(fd, 0x21, 0x01, 0x0100, (clk as u16) << 8 | d.ac_iface as u16, &mut b).map(|_| ())
    } else {
        let mut b = [rate as u8, (rate >> 8) as u8, (rate >> 16) as u8];
        control(fd, 0x22, 0x01, 0x0100, a.ep as u16, &mut b).map(|_| ())
    }
}

// ---------------------------------------------------------------- capture

pub struct Capture {
    pub channels: usize,
    pub rate: u32,
    pub frames: Arc<AtomicU64>,
    pub peaks: Arc<Vec<AtomicU32>>,
    pub errors: Arc<AtomicU64>,
    pub dir: PathBuf,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<Result<(), String>>>,
    pub mark: u64,
}

/// Decodes one little-endian sample of `subslot` bytes to −1…1.
#[inline]
pub fn sample(b: &[u8], subslot: usize) -> f32 {
    match subslot {
        2 => i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0,
        3 => (((b[0] as i32) << 8 | (b[1] as i32) << 16 | (b[2] as i32) << 24) >> 8) as f32 / 8388608.0,
        4 => i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32 / 2147483648.0,
        _ => 0.0,
    }
}

impl Capture {
    /// Starts streaming every channel of `a` at `rate`; with `write`, into one raw f32 file per channel in `dir`
    /// (without, only the meters run: the "always on" input view).
    pub fn start(fd: i32, d: &DeviceInfo, a: &StreamAlt, rate: u32, dir: PathBuf, write: bool, log: Arc<Mutex<Vec<String>>>) -> Result<Capture, String> {
        let lg = |s: String| { if let Ok(mut l) = log.lock() { l.push(s); } };
        if write { std::fs::create_dir_all(&dir).map_err(|e| format!("cache folder: {e}"))?; }
        // UAC2 sets the clock before the interface; UAC1 sets the endpoint rate after
        if d.uac == 2 { if let Err(e) = set_rate(fd, d, a, rate) { lg(format!("set rate {rate}: {e} (continuing)")); } }
        set_interface(fd, a.iface, a.alt).map_err(|e| format!("set interface {} alt {}: {e}", a.iface, a.alt))?;
        if d.uac == 1 { if let Err(e) = set_rate(fd, d, a, rate) { lg(format!("set rate {rate}: {e} (continuing)")); } }
        let real = current_rate(fd, d, a);
        let rate = if real > 0 { real } else { rate };
        let sp = speed(fd);
        lg(format!("streaming: UAC{} iface {} alt {} ep {:#04x} {} ch × {} bytes ({} bit) @ {} Hz, max packet {} B, interval {}, speed {}", d.uac, a.iface, a.alt, a.ep, a.channels, a.subslot, a.bits, rate, a.max_packet, a.interval, sp));
        let channels = a.channels as usize;
        let mut files = Vec::with_capacity(channels);
        if write { for c in 0..channels { files.push(BufWriter::with_capacity(1 << 18, File::create(dir.join(format!("ch{c}.f32"))).map_err(|e| format!("file: {e}"))?)); } }
        let frames = Arc::new(AtomicU64::new(0));
        let peaks = Arc::new((0..channels).map(|_| AtomicU32::new(0)).collect::<Vec<_>>());
        let errors = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (fr, pk, er, st) = (frames.clone(), peaks.clone(), errors.clone(), stop.clone());
        let (ep, max_packet, subslot) = (a.ep, a.max_packet as usize, a.subslot as usize);
        // high speed and faster: (micro)frames of 125 µs; full speed: 1 ms
        let packets = if sp >= 3 { 32 } else { 8 };
        let log2 = log.clone();
        let thread = std::thread::Builder::new().name("usb-audio-in".into()).spawn(move || -> Result<(), String> {
            const NURB: usize = 8;
            // each URB: header + iso packet descriptors in one 8-byte aligned block, data separately
            let (hdr, desc) = (std::mem::size_of::<Urb>(), std::mem::size_of::<IsoDesc>());
            let words = (hdr + desc * packets + 7) / 8;
            let mut blocks: Vec<Vec<u64>> = (0..NURB).map(|_| vec![0u64; words]).collect();
            let mut datas: Vec<Vec<u8>> = (0..NURB).map(|_| vec![0u8; max_packet * packets]).collect();
            let submit = |k: usize, blocks: &mut Vec<Vec<u64>>, datas: &mut Vec<Vec<u8>>| -> std::io::Result<()> {
                let p = blocks[k].as_mut_ptr() as *mut u8;
                unsafe {
                    std::ptr::write_bytes(p, 0, hdr + desc * packets);
                    let u = &mut *(p as *mut Urb);
                    u.typ = 0; u.endpoint = ep; u.flags = 2; // ISO, ASAP
                    u.buffer = datas[k].as_mut_ptr(); u.buffer_length = (max_packet * packets) as i32;
                    u.number_of_packets = packets as i32; u.usercontext = k;
                    let ds = p.add(hdr) as *mut IsoDesc;
                    for i in 0..packets { *ds.add(i) = IsoDesc { length: max_packet as u32, actual_length: 0, status: 0 }; }
                }
                io(fd, USBDEVFS_SUBMITURB, p).map(|_| ())
            };
            for k in 0..NURB { submit(k, &mut blocks, &mut datas).map_err(|e| format!("submit: {e}"))?; }
            let mut frame_buf = vec![0f32; channels];
            let bpf = channels * subslot;
            let mut idle = 0u32;
            while !st.load(Ordering::Relaxed) {
                let mut got: *mut u8 = std::ptr::null_mut();
                match io(fd, USBDEVFS_REAPURBNDELAY, &mut got as *mut *mut u8 as *mut u8) {
                    Ok(_) if !got.is_null() => {
                        idle = 0;
                        let k = unsafe { (*(got as *mut Urb)).usercontext };
                        let ds = unsafe { got.add(hdr) as *const IsoDesc };
                        for i in 0..packets {
                            let dsc = unsafe { *ds.add(i) };
                            if dsc.status != 0 { er.fetch_add(1, Ordering::Relaxed); continue; }
                            let data = &datas[k][i * max_packet..i * max_packet + (dsc.actual_length as usize).min(max_packet)];
                            let n = data.len() / bpf;
                            for f in 0..n {
                                for c in 0..channels {
                                    let v = sample(&data[f * bpf + c * subslot..], subslot);
                                    frame_buf[c] = v;
                                    if let Some(f) = files.get_mut(c) { let _ = f.write_all(&v.to_le_bytes()); }
                                }
                                for c in 0..channels {
                                    let a = frame_buf[c].abs();
                                    if a > f32::from_bits(pk[c].load(Ordering::Relaxed)) { pk[c].store(a.to_bits(), Ordering::Relaxed); }
                                }
                            }
                            fr.fetch_add(n as u64, Ordering::Relaxed);
                        }
                        if let Err(e) = submit(k, &mut blocks, &mut datas) { if let Ok(mut l) = log2.lock() { l.push(format!("resubmit: {e}")); } er.fetch_add(1, Ordering::Relaxed); }
                    }
                    Err(e) if e.raw_os_error() == Some(11) => { idle += 1; std::thread::sleep(std::time::Duration::from_micros(500)); if idle > 4000 { if let Ok(mut l) = log2.lock() { l.push("no data from the device for 2 s".into()); } idle = 0; } }
                    Err(e) => { if let Ok(mut l) = log2.lock() { l.push(format!("reap: {e}")); } er.fetch_add(1, Ordering::Relaxed); std::thread::sleep(std::time::Duration::from_millis(5)); if e.raw_os_error() == Some(19) { break; } }
                    _ => {}
                }
            }
            // cancel the URBs still in flight and collect them
            for k in 0..NURB { let _ = io(fd, USBDEVFS_DISCARDURB, blocks[k].as_mut_ptr() as *mut u8); }
            for _ in 0..200 { let mut got: *mut u8 = std::ptr::null_mut(); if io(fd, USBDEVFS_REAPURBNDELAY, &mut got as *mut *mut u8 as *mut u8).is_err() { std::thread::sleep(std::time::Duration::from_millis(2)); } }
            for f in files.iter_mut() { let _ = f.flush(); }
            Ok(())
        }).map_err(|e| format!("thread: {e}"))?;
        Ok(Capture { channels, rate, frames, peaks, errors, dir, stop, thread: Some(thread), mark: 0 })
    }

    pub fn stop(&mut self, fd: i32, a: &StreamAlt) -> Result<(), String> {
        self.stop.store(true, Ordering::Relaxed);
        let r = self.thread.take().map(|t| t.join().unwrap_or_else(|_| Err("capture thread panicked".into()))).unwrap_or(Ok(()));
        let _ = set_interface(fd, a.iface, 0);
        r
    }
    pub fn running(&self) -> bool { self.thread.as_ref().map(|t| !t.is_finished()).unwrap_or(false) }
    /// Peak of each channel since the last call (resets).
    pub fn take_peaks(&self) -> Vec<f32> { self.peaks.iter().map(|p| f32::from_bits(p.swap(0, Ordering::Relaxed))).collect() }
}

/// Reads `frames` samples of channel `ch` starting at `start` from a capture folder (raw little-endian f32).
pub fn read_channel(dir: &PathBuf, ch: usize, start: u64, frames: u64) -> std::io::Result<Vec<u8>> {
    let mut f = File::open(dir.join(format!("ch{ch}.f32")))?;
    let len = f.metadata()?.len() / 4;
    let s = start.min(len); let n = frames.min(len - s);
    f.seek(SeekFrom::Start(s * 4))?;
    let mut buf = vec![0u8; (n * 4) as usize];
    f.read_exact(&mut buf)?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A UAC2 device like the XR18: AC with clock 0x29, input terminal, output terminal (USB streaming, clock 0x29),
    /// AS interface 2 alt 0 (zero bandwidth) and alt 1 (18 ch, 4-byte subslots, 24 bit, iso IN 0x81, async).
    fn uac2_xr18_like() -> Vec<u8> {
        let mut v = vec![];
        v.extend([18, 1, 0x00, 0x02, 0xEF, 2, 1, 64, 0x88, 0x14, 0x11, 0x00, 0, 1, 1, 2, 3, 1]); // device (vendor 0x1488)
        v.extend([9, 2, 0, 0, 3, 1, 0, 0x80, 250]); // config (totals unused by the parser)
        v.extend([9, 4, 0, 0, 0, 1, 1, 0x20, 0]); // AC interface
        v.extend([9, 0x24, 0x01, 0x00, 0x02, 8, 0, 0, 0]); // AC header bcdADC 2.00
        v.extend([8, 0x24, 0x0A, 0x29, 0x03, 0x07, 0, 0]); // clock source 0x29
        v.extend([17, 0x24, 0x02, 0x01, 0x01, 0x02, 0, 0x29, 18, 0, 0, 0, 0, 0, 0, 0, 0]); // input terminal (mic) id 1 clk 0x29
        v.extend([12, 0x24, 0x03, 0x16, 0x01, 0x01, 0, 0x01, 0x29, 0, 0, 0]); // output terminal USB streaming id 0x16 clk 0x29
        v.extend([9, 4, 2, 0, 0, 1, 2, 0x20, 0]); // AS iface 2 alt 0
        v.extend([9, 4, 2, 1, 1, 1, 2, 0x20, 0]); // AS iface 2 alt 1
        v.extend([16, 0x24, 0x01, 0x16, 0, 1, 1, 0, 0, 0, 18, 0, 0, 0, 0, 0]); // AS general: link 0x16, type I, PCM, 18 ch
        v.extend([6, 0x24, 0x02, 1, 4, 24]); // format type I: subslot 4, 24 bit
        v.extend([7, 5, 0x81, 0x05, 0x60, 0x01, 1]); // iso IN async, max packet 352
        v
    }

    #[test]
    fn parses_uac2() {
        let d = parse_descriptors(&uac2_xr18_like());
        assert_eq!(d.uac, 2); assert_eq!(d.ac_iface, 0); assert_eq!(d.clocks, vec![0x29]); assert_eq!(d.vendor, 0x1488);
        let a = d.best_input().expect("input");
        assert_eq!((a.iface, a.alt, a.channels, a.subslot, a.bits, a.ep, a.max_packet), (2, 1, 18, 4, 24, 0x81, 352));
        assert_eq!(d.clock_for(a), Some(0x29));
        assert!(d.best_output().is_none());
    }

    #[test]
    fn parses_uac1() {
        let mut v = vec![];
        v.extend([9, 4, 0, 0, 0, 1, 1, 0, 0]);
        v.extend([9, 0x24, 0x01, 0x00, 0x01, 30, 0, 1, 1]); // AC header 1.00
        v.extend([9, 4, 1, 1, 1, 1, 2, 0, 0]);
        v.extend([7, 0x24, 0x01, 0x02, 1, 0x01, 0x00]); // AS general PCM
        v.extend([14, 0x24, 0x02, 1, 2, 3, 24, 2, 0x44, 0xAC, 0x00, 0x80, 0xBB, 0x00]); // 2 ch, 3 bytes, 24 bit, 44.1/48k
        v.extend([9, 5, 0x82, 0x0D, 0x26, 0x01, 1, 0, 0]); // iso IN sync, 294 B
        let d = parse_descriptors(&v);
        assert_eq!(d.uac, 1);
        let a = d.best_input().unwrap();
        assert_eq!((a.channels, a.subslot, a.bits, a.ep, a.max_packet), (2, 3, 24, 0x82, 294));
        assert_eq!(a.rates, vec![44100, 48000]);
    }

    #[test]
    fn skips_feedback_endpoints_and_counts_extra_transactions() {
        let mut v = uac2_xr18_like();
        v.extend([9, 4, 1, 1, 2, 1, 2, 0x20, 0]);
        v.extend([16, 0x24, 0x01, 0x01, 0, 1, 1, 0, 0, 0, 32, 0, 0, 0, 0, 0]);
        v.extend([6, 0x24, 0x02, 1, 4, 24]);
        v.extend([7, 5, 0x01, 0x05, 0x00, 0x0C, 1]); // iso OUT, 1024 × 2 transactions
        v.extend([7, 5, 0x82, 0x11, 0x04, 0x00, 4]); // feedback IN (usage 1)
        let d = parse_descriptors(&v);
        let o = d.best_output().unwrap();
        assert_eq!((o.channels, o.ep, o.max_packet), (32, 0x01, 2048));
        assert_eq!(d.best_input().unwrap().channels, 18);
    }

    #[test]
    fn decodes_samples() {
        assert!((sample(&[0x00, 0x40], 2) - 0.5).abs() < 1e-6);
        assert!((sample(&[0x00, 0x00, 0xC0], 3) + 0.5).abs() < 1e-6);
        assert!((sample(&[0, 0, 0, 0x40], 4) - 0.5).abs() < 1e-6);
    }

    #[test]
    fn ioctl_numbers_match_linux() {
        assert_eq!(std::mem::size_of::<Urb>(), 56);
        assert_eq!(USBDEVFS_CONTROL, 0xC0185500);
        assert_eq!(USBDEVFS_SETINTERFACE, 0x80085504);
        assert_eq!(USBDEVFS_SUBMITURB, 0x8038550A);
        assert_eq!(USBDEVFS_DISCARDURB, 0x550B);
        assert_eq!(USBDEVFS_REAPURBNDELAY, 0x4008550D);
    }
}
