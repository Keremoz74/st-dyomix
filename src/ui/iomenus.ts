// Channel strip I/O (Logic style): input and output menus for multi-channel audio interfaces,
// and the surround panner (small pad on the strip, large window with LFE and speaker levels).
import type { Commands } from '../commands';
import type { Track } from '../model';
import { h, MenuItem } from './dom';
import { FloatWin, fwRow } from './floatwin';
import { speakersOf, trackGains, posFromPan, channelsOf } from '../audio/surround';

export function inputLabel(cmd: Commands, t: Track) {
  const [a, b] = cmd.engine.inputChans(t);
  return b != null ? `Input ${a + 1}-${b + 1}` : `Input ${a + 1}`;
}

export function inputMenu(cmd: Commands, t: Track): MenuItem[] {
  const n = cmd.engine.inputChannels, cur = t.input ?? { ch: 0 };
  const mono: MenuItem[] = Array.from({ length: n }, (_, c) => [`Input ${c + 1}`, '', () => cmd.setTrackInput(t.id, { ch: c }), !cur.stereo && cur.ch === c] as MenuItem);
  const stereo: MenuItem[] = Array.from({ length: Math.floor(n / 2) }, (_, k) => [`Input ${2 * k + 1}-${2 * k + 2}`, '', () => cmd.setTrackInput(t.id, { ch: 2 * k, stereo: true }), !!cur.stereo && cur.ch === 2 * k] as MenuItem);
  return [
    { header: `${cmd.engine.inputLabel || 'Audio input'} · ${n} input${n === 1 ? '' : 's'}` },
    ...(n > 8 ? [{ label: 'Mono', sub: mono } as MenuItem] : mono),
    ...(stereo.length ? ['-' as MenuItem, ...(n > 8 ? [{ label: 'Stereo', sub: stereo } as MenuItem] : stereo)] : []),
    '-',
    ['Detect Inputs of the Audio Interface', '', cmd.detectInputs],
    ['Input Monitoring', 'I', () => cmd.toggleTrack('monitor', t.id), !!t.monitor],
    ['Record Enable', 'R', () => cmd.toggleTrack('armed', t.id), !!t.armed],
    { header: 'Arm several tracks (R) to record them all at once' },
    ['Recording Settings…', '', () => cmd.openSettings('recording')],
  ];
}

export function outputLabel(cmd: Commands, t: Track | null) {
  if (!t) { const n = channelsOf(cmd.store.project.format); return n > 2 ? `Out 1-${n}` : 'Out 1-2'; }
  if (t.parent) return cmd.store.track(t.parent)?.name ?? 'Stack';
  const o = t.output ?? 0;
  return o > 0 ? `Out ${2 * o + 1}-${2 * o + 2}` : cmd.store.project.format && cmd.store.project.format !== 'stereo' ? `Surround ${cmd.store.project.format}` : 'Stereo Out';
}

export function outputMenu(cmd: Commands, t: Track | null): MenuItem[] {
  const dev = cmd.engine.outputChannels;
  const fmt = cmd.store.project.format ?? 'stereo', used = channelsOf(fmt);
  if (!t) return [
    { header: `Main output · device: ${dev} outputs` },
    ...(['stereo', '5.1', '7.1'] as const).map(f => [f === 'stereo' ? 'Stereo (2.0)' : `${f} Surround`, '', () => cmd.setFormat(f), fmt === f] as MenuItem),
    { header: fmt !== 'stereo' && dev < used ? 'Monitoring a stereo downmix (device has 2 outputs)' : 'Bounce writes every channel' },
  ];
  if (t.parent) return [{ header: 'Output' }, [outputLabel(cmd, t), '', () => {}, true], { header: 'Tracks in a Track Stack play through the stack' }];
  const pairs = Math.max(4, Math.floor(dev / 2));
  const firstFree = Math.ceil(used / 2);
  const outs: MenuItem[] = [];
  for (let k = firstFree; k < Math.max(pairs, firstFree + 1); k++) {
    const ok = 2 * k + 1 < dev;
    outs.push([`Out ${2 * k + 1}-${2 * k + 2}${ok ? '' : '  (not on this device)'}`, '', () => cmd.setTrackOutput(t.id, k), (t.output ?? 0) === k]);
  }
  return [
    { header: 'Output' },
    [fmt === 'stereo' ? 'Stereo Out' : `Surround ${fmt} (main mix)`, '', () => cmd.setTrackOutput(t.id, 0), !(t.output ?? 0)],
    '-',
    { header: `Direct outputs of the audio interface (${dev} outputs)` },
    ...outs,
    { header: 'Use direct outputs for headphone mixes or outboard gear' },
  ];
}

// ---------- surround panner ----------
function drawPad(c: HTMLCanvasElement, cmd: Commands, t: Track, big: boolean) {
  const fmt = cmd.store.project.format ?? 'stereo';
  const dpr = devicePixelRatio || 1, w = c.clientWidth, hh = c.clientHeight; if (!w) return;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); }
  const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cx = w / 2, cy = hh / 2, R = Math.min(w, hh) / 2 - (big ? 22 : 4);
  g.fillStyle = '#0d0e11'; g.fillRect(0, 0, w, hh);
  g.strokeStyle = '#ffffff1a'; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.arc(cx, cy, R / 2, 0, Math.PI * 2); g.stroke();
  const pos = t.spos ?? posFromPan(t.pan), gains = trackGains(fmt, t);
  speakersOf(fmt).forEach((s, i) => {
    if (s.az == null) return;
    const a = (s.az * Math.PI) / 180, x = cx + Math.sin(a) * R, y = cy - Math.cos(a) * R;
    const lvl = gains[i];
    g.fillStyle = `rgba(76,154,255,${0.25 + lvl * 0.75})`;
    g.beginPath(); g.arc(x, y, big ? 9 + lvl * 6 : 3 + lvl * 2, 0, Math.PI * 2); g.fill();
    if (big) { g.fillStyle = '#c9ccd3'; g.font = '600 10px Inter, sans-serif'; g.textAlign = 'center'; g.fillText(s.name, x, y + (y < cy ? -16 : 24)); g.fillText(`${lvl > 0.001 ? (20 * Math.log10(lvl)).toFixed(1) : '−∞'}`, x, y + (y < cy ? -5 : 35)); }
  });
  const px = cx + pos.x * R, py = cy - pos.y * R;
  g.fillStyle = t.color; g.strokeStyle = '#fff'; g.lineWidth = big ? 2 : 1.2;
  g.beginPath(); g.arc(px, py, big ? 9 : 4, 0, Math.PI * 2); g.fill(); g.stroke();
  g.textAlign = 'left';
}

function bindPad(c: HTMLCanvasElement, cmd: Commands, t: Track, big: boolean, redraw: () => void) {
  c.style.touchAction = 'none';
  c.addEventListener('pointerdown', e => {
    e.preventDefault(); c.setPointerCapture(e.pointerId);
    cmd.store.checkpoint();
    const set = (ev: PointerEvent) => {
      const r = c.getBoundingClientRect(), R = Math.min(r.width, r.height) / 2 - (big ? 22 : 4);
      let x = (ev.clientX - r.left - r.width / 2) / R, y = -(ev.clientY - r.top - r.height / 2) / R;
      const d = Math.hypot(x, y); if (d > 1) { x /= d; y /= d; }
      cmd.setSurroundPos(t.id, { x, y, lfeOnly: false }); redraw();
    };
    if (big) set(e);
    const move = (ev: PointerEvent) => set(ev);
    const up = () => { c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); };
    c.addEventListener('pointermove', move); c.addEventListener('pointerup', up);
  });
}

const bigWin = new FloatWin('Surround Panner', 340);
export function openSurroundWindow(cmd: Commands, t: Track) {
  const c = h('canvas', { class: 'sur-big', 'aria-label': `${t.name} surround position` }) as HTMLCanvasElement;
  const lfe = h('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(t.spos?.lfe ?? 0), 'aria-label': 'LFE send' }) as HTMLInputElement;
  const redraw = () => drawPad(c, cmd, t, true);
  lfe.addEventListener('input', () => { const p = t.spos ?? posFromPan(t.pan); cmd.setSurroundPos(t.id, { ...p, lfe: parseFloat(lfe.value) }); redraw(); });
  bindPad(c, cmd, t, true, redraw);
  bigWin.open([
    h('div', { class: 'fw-hint' }, `${t.name} · ${cmd.store.project.format}: drag the dot. Speaker levels in dB.`),
    c,
    fwRow('LFE send', lfe),
    h('div', { style: { display: 'flex', gap: '6px' } },
      h('button', { class: 'pw-btn', onClick: () => { cmd.setSurroundPos(t.id, { x: 0, y: 1 }); redraw(); } }, 'Front Centre'),
      h('button', { class: 'pw-btn', onClick: () => { cmd.setSurroundPos(t.id, { x: 0, y: 0 }); redraw(); } }, 'Centre of Room'),
      h('button', { class: 'pw-btn', onClick: () => { cmd.setSurroundPos(t.id, posFromPan(t.pan)); redraw(); } }, 'From Pan')),
  ]);
  requestAnimationFrame(redraw);
}

/** Small surround pad that replaces the pan knob on channel strips when the mix is surround. */
export function surroundPad(cmd: Commands, t: Track) {
  const c = h('canvas', { class: 'st-sur', role: 'slider', 'aria-label': `${t.name} surround position (double-tap for the large panner)`, title: 'Surround: drag the dot · double-click for the large panner' }) as HTMLCanvasElement;
  const redraw = () => drawPad(c, cmd, t, false);
  bindPad(c, cmd, t, false, redraw);
  c.addEventListener('dblclick', () => openSurroundWindow(cmd, t));
  requestAnimationFrame(redraw);
  return { el: c, redraw };
}
