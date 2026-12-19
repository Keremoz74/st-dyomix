// USB mixer input (Android): the app's own USB Audio Class driver.
// Android's audio system gives apps two input channels at most. To get every channel of a digital mixer
// (XR18: 18, X32: 32, Wing: 48, any class-compliant interface) the Kotlin side (window.OzmixUsb) opens the
// device and the Rust side (src-tauri/src/usbcore.rs) streams it and writes one file per channel.

const T = () => (window as any).__TAURI__;
const invoke = (cmd: string, args?: any): Promise<any> => T().core.invoke(cmd, args);
const bridge = (): any => (window as any).OzmixUsb;

export interface UsbDev { name: string; product: string; maker: string; vid: number; pid: number }
export interface UsbInfo {
  product: string; maker: string; uac: number; vendor: number; speed: number;
  inputs: number; outputs: number; bits: number; rates: number[]; rate: number;
}
export interface UsbLevels { running: boolean; frames?: number; errors?: number; peaks?: number[]; rate?: number }

/** The USB driver exists in this build (Android app). */
export const usbAvailable = () => !!bridge() && !!T()?.core?.invoke;

export interface UsbAny extends UsbDev { cls: number; audio: boolean; perm: boolean; ifaces: string[] }
/** Diagnostics: every USB device Android sees. */
export const usbAllDevices = (): UsbAny[] => { try { return JSON.parse(bridge()?.allDevices?.() ?? '[]'); } catch { return []; } };
export const usbHostInfo = (): { usbHost?: boolean; sdk?: number; model?: string; count?: number; audio?: string[]; events?: string[]; bus?: string[] } => { try { return JSON.parse(bridge()?.host?.() ?? '{}'); } catch { return {}; } };
/** The Kotlin bridge exists (Android app) even if Tauri isn't reachable. */
export const usbBridge = () => !!bridge();
export const usbDevices = (): UsbDev[] => { try { return JSON.parse(bridge()?.devices() ?? '[]'); } catch { return []; } };

const state = { info: null as UsbInfo | null, cache: '', listeners: new Set<() => void>(), userClosed: false };
/** The user disconnected: don't reconnect on our own until a device is plugged in again. */
export const usbUserClosed = () => state.userClosed;
export const usbInfo = () => state.info;
export const onUsbChange = (f: () => void) => { state.listeners.add(f); return () => state.listeners.delete(f); };
const changed = () => state.listeners.forEach(f => { try { f(); } catch { /* listener */ } });

// Kotlin calls this when a device is plugged in or unplugged or permission is answered
(window as any).__ozmixUsb = () => {
  const st = status();
  if (st.state !== 'asking') state.userClosed = false;
  if (state.info && st.state === 'detached') { state.info = null; invoke('usb_close').catch(() => {}); window.dispatchEvent(new CustomEvent('daw-toast', { detail: 'USB mixer disconnected' })); }
  changed();
};

const status = (): any => { try { return JSON.parse(bridge()?.status() ?? '{}'); } catch { return {}; } };

const b64 = (s: string) => { const b = atob(s), a = new Array<number>(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };

/** Opens a device (Android asks for permission the first time) and reads how many channels it has. */
export async function usbConnect(name = ''): Promise<UsbInfo> {
  if (!usbAvailable()) throw new Error('USB mixers are supported in the Android app');
  let st = bridge().open(name);
  if (st === 'none') throw new Error('No USB audio device found. Connect the mixer with a USB OTG cable.');
  // wait for the user to answer the permission dialog
  for (let i = 0; i < 600 && (st === 'asking' || st === 'idle'); i++) { await new Promise(r => setTimeout(r, 100)); st = status().state; }
  const s = status();
  if (s.state === 'denied') throw new Error('USB permission was not given');
  if (!String(s.state).startsWith('open') || !s.fd) throw new Error(s.state?.startsWith('error') ? s.state.slice(7) : 'The USB device could not be opened');
  const r = await invoke('usb_probe', { fd: s.fd, desc: b64(s.desc) });
  state.cache = s.cache;
  state.info = { ...r, product: s.product, maker: s.maker };
  if (!r.inputs) throw new Error(`${s.product}: no USB audio inputs found (see the USB log)`);
  changed();
  return state.info!;
}

export async function usbDisconnect() {
  await stopMeters();
  await invoke('usb_close').catch(() => {});
  try { bridge()?.close(); } catch { /* bridge */ }
  state.info = null;
  state.userClosed = true;
  changed();
}

const want = (rate: number) => {
  const rs = state.info?.rates ?? [];
  if (!rs.length || rs.includes(rate)) return rate;
  return rs.includes(48000) ? 48000 : rs[0];
};

// ---------- meters (stream runs without writing files) ----------
let meterUsers = 0;
export async function startMeters(rate: number) {
  meterUsers++;
  if (!state.info || recording) return;
  await invoke('usb_start', { rate: want(rate), dir: state.cache, record: false });
}
export async function stopMeters() {
  meterUsers = Math.max(0, meterUsers - 1);
  if (!state.info || recording || meterUsers) return;
  await invoke('usb_stop').catch(() => {});
}
export const usbLevels = (): Promise<UsbLevels> => state.info ? invoke('usb_levels') : Promise.resolve({ running: false });
export const usbLog = (): Promise<string[]> => invoke('usb_log').catch(() => []);

// ---------- recording ----------
let recording = false;
/** Starts writing every channel to disk. Returns the stream's sample rate. */
export async function usbRecStart(rate: number): Promise<number> {
  recording = true;
  try { const r = await invoke('usb_start', { rate: want(rate), dir: state.cache, record: true }); return r.rate; }
  catch (e) { recording = false; throw e; }
}
/** Marks the moment the song starts (frame count in the stream). */
export const usbRecMark = (): Promise<number> => invoke('usb_mark');
export interface UsbTake { channels: number; rate: number; frames: number; mark: number; errors: number }
export async function usbRecStop(): Promise<UsbTake> {
  try { return await invoke('usb_stop'); }
  finally {
    recording = false;
    if (meterUsers && state.info) invoke('usb_start', { rate: state.info.rate || 48000, dir: state.cache, record: false }).catch(() => {});
  }
}
/** One recorded channel (in pieces, so long takes don't need one huge transfer). */
export async function usbReadChannel(ch: number, frames: number): Promise<Float32Array> {
  const out = new Float32Array(frames), step = 1 << 21;
  for (let s = 0; s < frames; s += step) {
    const n = Math.min(step, frames - s);
    const buf: ArrayBuffer = await invoke('usb_read', { ch, start: s, frames: n });
    out.set(new Float32Array(buf, 0, Math.min(n, buf.byteLength >> 2)), s);
  }
  return out;
}
