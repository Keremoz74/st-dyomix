// USB Mixer window: connect a digital mixer over USB (Android), see every input channel's level live,
// make one armed track per channel and read the driver's log.
import { h } from './dom';
import { FloatWin } from './floatwin';
import type { Commands } from '../commands';
import { usbAvailable, usbBridge, usbAllDevices, usbHostInfo, usbDevices, usbConnect, usbDisconnect, usbInfo, usbLevels, usbLog, startMeters, stopMeters, onUsbChange, usbUserClosed } from '../audio/usb';

const win = new FloatWin('USB Mixer', 560);
let timer = 0, metersOn = false;
const toast = (m: string) => window.dispatchEvent(new CustomEvent('daw-toast', { detail: m }));

const dbOf = (p: number) => p > 0 ? 20 * Math.log10(p) : -120;
const speedName = (s: number) => ['unknown', 'Low', 'Full', 'High', 'Wireless', 'Super'][s] ?? `${s}`;

function meterCanvas(n: number) {
  const cv = h('canvas', { class: 'usb-meters', 'aria-label': `${n} input channel meters` }) as HTMLCanvasElement;
  const hold = new Float32Array(n), peak = new Float32Array(n), clip = new Uint8Array(n);
  const draw = () => {
    const w = cv.clientWidth || 520, ht = 170, dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(ht * dpr); cv.style.height = `${ht}px`; }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#16181c'; g.fillRect(0, 0, w, ht);
    const cw = w / n, top = 12, bot = ht - 18, mh = bot - top;
    const y = (db: number) => top + mh * Math.min(1, Math.max(0, -db / 60));
    g.strokeStyle = '#2a2e35'; g.lineWidth = 1; g.font = '9px system-ui'; g.fillStyle = '#6b7280';
    for (const d of [0, -6, -12, -24, -48]) { const yy = Math.round(y(d)) + 0.5; g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); }
    for (let c = 0; c < n; c++) {
      const x = c * cw + 1.5, bw = Math.max(2, cw - 3), db = dbOf(peak[c]), yy = y(db);
      const grad = g.createLinearGradient(0, bot, 0, top);
      grad.addColorStop(0, '#22c55e'); grad.addColorStop(0.7, '#a3e635'); grad.addColorStop(0.85, '#facc15'); grad.addColorStop(1, '#ef4444');
      g.fillStyle = '#23272e'; g.fillRect(x, top, bw, mh);
      g.fillStyle = grad; g.fillRect(x, yy, bw, bot - yy);
      const hy = y(dbOf(hold[c])); g.fillStyle = '#e5e7eb'; g.fillRect(x, hy - 1, bw, 2);
      g.fillStyle = clip[c] ? '#ef4444' : '#3a3f47'; g.fillRect(x, 2, bw, 7);
      g.fillStyle = '#9ca3af'; g.textAlign = 'center'; g.fillText(String(c + 1), x + bw / 2, ht - 5);
    }
  };
  cv.addEventListener('click', () => { clip.fill(0); hold.fill(0); draw(); });
  return {
    cv, draw,
    update(p: number[]) {
      for (let c = 0; c < n; c++) {
        const v = p[c] ?? 0;
        peak[c] = Math.max(v, peak[c] * 0.82);
        hold[c] = v > hold[c] ? v : hold[c] * 0.995;
        if (v >= 0.999) clip[c] = 1;
      }
      draw();
    },
  };
}

function stopTimer() { clearInterval(timer); timer = 0; if (metersOn) { metersOn = false; stopMeters(); } }

export function openUsbPanel(cmd: Commands) {
  const render = async () => {
    stopTimer();
    const info = usbInfo();
    const body: HTMLElement[] = [];
    if (!usbAvailable()) {
      const android = /android/i.test(navigator.userAgent);
      body.push(h('div', { class: 'fw-hint' }, android
        ? `The USB driver is not reachable in this app window (bridge: ${usbBridge() ? 'yes' : 'missing'}, Tauri: ${(window as any).__TAURI__?.core ? 'yes' : 'missing'}). Close the app completely and open it again; if this stays, send a screenshot of this window.`
        : 'USB mixers with all their channels work in the Android app. On a computer, the audio interface\'s driver provides the channels (Settings › Audio › Channels).'));
      win.open(body); return;
    }
    if (!info) {
      const devs = usbDevices();
      body.push(h('div', { class: 'fw-hint' }, devs.length
        ? 'Tap Connect and allow access when Android asks. The app reads the mixer\'s channel count and shows every input.'
        : 'No USB audio device found. X32 / M32: use the USB-B socket of the X-USB card on the BACK of the console (the USB socket on the top panel is only for USB sticks). XR18 / XR16 / XR12: the USB-B socket on the back. Connect through a USB OTG adapter (USB-C or micro-USB to USB-B cable).'));
      for (const d of devs) {
        body.push(h('div', { class: 'fw-row' }, h('span', { class: 'fw-label', style: { flex: '1' } }, `${d.maker ? d.maker + ' ' : ''}${d.product}`),
          h('button', { class: 'pw-btn on', onClick: async (e: Event) => {
            (e.target as HTMLButtonElement).textContent = 'Connecting…';
            try { const i = await usbConnect(d.name); cmd.engine.inputChannels = i.inputs; cmd.engine.inputLabel = i.product; cmd.store.emit('structure'); toast(`${i.product}: ${i.inputs} inputs`); }
            catch (err) { toast(String((err as Error)?.message ?? err)); }
            render();
          } }, 'Connect')));
      }
      // diagnostics: what Android sees on USB
      const host = usbHostInfo(), all = usbAllDevices();
      const diag = [
        `Tablet: ${host.model ?? '?'} · Android SDK ${host.sdk ?? '?'} · USB host: ${host.usbHost === false ? 'NOT SUPPORTED' : host.usbHost ? 'yes' : '?'}`,
        all.length ? `USB devices Android sees (${all.length}):` : 'Android sees NO USB device at all → cable / OTG adapter / port problem (the app cannot see past this point).',
        ...all.map(d => `• ${d.maker} ${d.product} [${d.vid.toString(16).padStart(4, '0')}:${d.pid.toString(16).padStart(4, '0')}] ${d.audio ? 'AUDIO' : 'no audio interface'}${d.perm ? ' · permitted' : ''}\n    ${d.ifaces.join('\n    ')}`),
        `USB list size: ${host.count ?? '?'}`,
        'Android audio devices:', ...(host.audio ?? ['?']).map(a => '  ' + a),
        'USB events since app start:', ...((host.events?.length ? host.events : ['(none)']).map(a => '  ' + a)),
        '/dev/bus/usb:', ...((host.bus?.length ? host.bus : ['(empty)']).map(a => '  ' + a)),
      ].join('\n');
      body.push(h('div', { class: 'fw-label' }, 'USB Diagnostics'), h('pre', { class: 'usb-log' }, diag));
      body.push(h('div', { style: { display: 'flex', gap: '8px' } },
        h('button', { class: 'pw-btn', onClick: () => render() }, 'Refresh'),
        h('button', { class: 'pw-btn', onClick: () => { navigator.clipboard?.writeText(diag).then(() => toast('Diagnostics copied'), () => {}); } }, 'Copy'),
        h('button', { class: 'pw-btn', onClick: () => showLog() }, 'USB Log')));
      win.open(body); return;
    }
    const m = meterCanvas(info.inputs);
    const stat = h('span', { class: 'fw-hint' }, 'starting…');
    body.push(
      h('div', { class: 'usb-head' },
        h('b', {}, `${info.maker ? info.maker + ' ' : ''}${info.product}`),
        h('span', { class: 'usb-badge' }, `${info.inputs} IN`), h('span', { class: 'usb-badge' }, `${info.outputs} OUT`),
        h('span', { class: 'fw-hint' }, `USB Audio Class ${info.uac} · ${speedName(info.speed)} speed · ${info.bits}-bit · ${(info.rate || 48000) / 1000} kHz`)),
      m.cv, stat,
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h('button', { class: 'pw-btn on', onClick: () => { const n = cmd.usbTracks(); toast(n ? `${n} tracks armed: press Record to record every channel` : 'All channels already have armed tracks'); } }, `Record All ${info.inputs} Channels`),
        h('button', { class: 'pw-btn', onClick: () => showLog() }, 'USB Log'),
        h('button', { class: 'pw-btn', onClick: async () => { await usbDisconnect(); cmd.engine.inputChannels = 2; cmd.engine.inputLabel = ''; cmd.store.emit('structure'); render(); } }, 'Disconnect')),
      h('div', { class: 'fw-hint' }, 'Every armed audio track records its own mixer channel (choose it with the track\'s Input). Monitoring happens on the mixer itself, with no delay. Tap the meters to reset the clip lights.'),
    );
    win.open(body);
    m.draw();
    try { await startMeters(cmd.engine.ctx.sampleRate); metersOn = true; }
    catch (e) { stat.textContent = `Could not start the USB stream: ${(e as Error)?.message ?? e}. Open the USB Log for details.`; return; }
    let lastF = 0, lastT = performance.now();
    timer = window.setInterval(async () => {
      const l = await usbLevels();
      if (!win.isOpen) return stopTimer();
      if (l.peaks) m.update(l.peaks);
      const now = performance.now();
      if (now - lastT > 1000 && l.frames != null) {
        const rate = (l.frames - lastF) / ((now - lastT) / 1000);
        stat.textContent = l.running ? `Streaming ${info.inputs} channels · ${(rate / 1000).toFixed(1)} kHz measured${l.errors ? ` · ${l.errors} packet errors` : ''}` : 'Stream stopped (see USB Log)';
        lastF = l.frames; lastT = now;
      }
    }, 50);
  };
  win.onClose = () => stopTimer();
  render();
}

const logWin = new FloatWin('USB Log', 560);
async function showLog() {
  const lines = await usbLog();
  const pre = h('pre', { class: 'usb-log' }, lines.join('\n') || '(empty)');
  logWin.open([
    pre,
    h('div', { style: { display: 'flex', gap: '8px' } },
      h('button', { class: 'pw-btn', onClick: () => showLog() }, 'Refresh'),
      h('button', { class: 'pw-btn', onClick: () => { navigator.clipboard?.writeText(lines.join('\n')).then(() => toast('Log copied'), () => {}); } }, 'Copy')),
  ]);
}

/** Connects automatically when a USB audio device is present (at start and when plugged in). */
export function autoUsb(cmd: Commands) {
  if (!usbAvailable()) return;
  let busy = false;
  const tryConnect = async () => {
    if (busy || usbInfo() || usbUserClosed() || !usbDevices().length) return;
    busy = true;
    try {
      const i = await usbConnect();
      cmd.engine.inputChannels = i.inputs; cmd.engine.inputLabel = i.product; cmd.store.emit('structure');
      toast(`${i.product} connected: ${i.inputs} inputs, ${i.outputs} outputs`);
      openUsbPanel(cmd);
    } catch (e) { toast(String((e as Error)?.message ?? e)); }
    busy = false;
  };
  onUsbChange(() => { if (!usbInfo()) { cmd.engine.inputChannels = 2; cmd.engine.inputLabel = ''; cmd.store.emit('structure'); if (win.isOpen) openUsbPanel(cmd); } tryConnect(); });
  setTimeout(tryConnect, 1500);
}
