// Drum Kit window: every piece of a drum track (kick, snare, hi-hat, three toms, crash, ride, percussion)
// on its own channel, like a multi-output drum plug-in: own compressor (and any other plug-ins), level,
// mute and solo, with live gain-reduction and level meters.
import { h, icon, openMenu, MenuItem } from './dom';
import { FloatWin } from './floatwin';
import type { Commands } from '../commands';
import { kitOwner } from '../model';
import { KIT_PIECES, KIT_NAMES, KIT_COLORS, KIT_STYLES, COMP_PRESETS, KitPiece } from '../audio/comppresets';
import { PLUGINS } from '../audio/plugins';
import { fxMenu } from './pluginmenu';
import { kitActive } from '../audio/engine';

const win = new FloatWin('Drum Kit', Math.min(900, innerWidth - 16));
let trackId = '', raf = 0, subscribed = false;
let current: (() => void) | null = null;
const dbOf = (v: number) => v > 1e-6 ? 20 * Math.log10(v) : -120;
const presetName = (params: Record<string, number>) => {
  const hit = Object.entries(COMP_PRESETS).find(([, p]) => Object.keys(p).every(k => Math.abs((params[k] ?? 0) - p[k]) < 1e-6));
  return hit ? hit[0].replace(/^.* › /, '') : 'Custom';
};

export function openKitWindow(cmd: Commands, id: string) {
  trackId = id;
  const { store } = cmd;
  const meters: { gr: HTMLElement; grT: HTMLElement; lv: HTMLElement; piece: KitPiece; comp: () => string | undefined }[] = [];

  const render = () => {
    meters.length = 0;
    const t = store.track(trackId);
    if (!t || !win.isOpen && !t) return;
    const on = kitActive(t);
    const busComp = t.inserts.find(i => i.type === 'comp');
    const head = h('div', { class: 'kit-head' },
      h('b', { class: 'kit-title', style: { color: t.color } }, t.name),
      h('button', { class: 'pw-btn' + (on ? ' on' : ''), 'aria-pressed': String(on), title: 'Process every piece on its own channel', onClick: () => cmd.setKitOn(t.id, !on) }, icon('power', 13), on ? ' Piece Channels On' : ' Piece Channels Off'),
      (() => { const b: HTMLButtonElement = h('button', { class: 'pw-btn', 'aria-haspopup': 'menu', title: 'Set every piece\'s compressor for a style', onClick: () => openMenu(b, Object.keys(KIT_STYLES).map(s => [s, '', () => cmd.applyKitStyle(t.id, s)] as MenuItem)) }, 'Kit Style', icon('chevron', 10)); return b; })(),
      h('span', { class: 'grow' }),
      h('button', { class: 'pw-btn', title: 'The compressor on the whole kit (track insert)', onClick: () => { if (busComp) cmd.openPlugin(t.id, busComp.id); else cmd.addPlugin(t.id, 'comp'); } }, busComp ? 'Kit Bus Compressor' : '+ Kit Bus Compressor'));
    if (!on) {
      win.open([head, h('div', { class: 'fw-hint' }, 'Turn on Piece Channels to give the kick, snare, hi-hat, each tom and the cymbals their own compressor, level, mute and solo. Each piece starts with a compressor set for it.')]);
      return;
    }
    const strips = KIT_PIECES.map(k => {
      const pc = t.kit!.pieces[k] ?? { inserts: [], volume: 0 };
      const owner = kitOwner(t.id, k), comp = pc.inserts.find(i => i.type === 'comp');
      const gr = h('div', { class: 'kit-gr-fill' }), grT = h('span', { class: 'kit-gr-t' }, '0.0'), lv = h('div', { class: 'kit-lv-fill' });
      meters.push({ gr, grT, lv, piece: k, comp: () => pc.inserts.find(i => i.type === 'comp' && !i.bypass)?.id });
      const slots = pc.inserts.map(ins => {
        const name = ins.type === 'comp' ? presetName(ins.params) : (PLUGINS[ins.type]?.short ?? ins.type);
        const s = h('div', { class: 'st-slot st-fx' + (ins.bypass ? ' byp' : '') },
          h('button', { class: 'st-fx-pow', 'aria-label': `${ins.bypass ? 'Enable' : 'Bypass'} ${name}`, onClick: () => cmd.toggleBypass(owner, ins.id) }, icon('power', 10)),
          h('button', { class: 'st-fx-name', title: `${PLUGINS[ins.type]?.name ?? ins.type}: ${name}`, onClick: () => cmd.togglePlugin(owner, ins.id) }, name));
        s.addEventListener('contextmenu', e => { e.preventDefault(); openMenu(s, [['Open', '', () => cmd.openPlugin(owner, ins.id)], ['Remove', '', () => cmd.removePlugin(owner, ins.id)], ['Move Up', '', () => cmd.movePlugin(owner, ins.id, -1)], ['Move Down', '', () => cmd.movePlugin(owner, ins.id, 1)]]); });
        return s;
      });
      const add: HTMLButtonElement = h('button', { class: 'st-slot st-add', title: `Add a plug-in to the ${KIT_NAMES[k]}`, onClick: () => openMenu(add, fxMenu(cmd, (type, wam, nat) => cmd.addPlugin(owner, type, wam, nat))) }, '+');
      const fader = h('input', { type: 'range', class: 'kit-fader', min: '-60', max: '12', step: '0.1', value: String(pc.volume), 'aria-label': `${KIT_NAMES[k]} level` }) as HTMLInputElement;
      const fv = h('span', { class: 'kit-fv' }, `${pc.volume.toFixed(1)}`);
      fader.addEventListener('pointerdown', () => store.checkpoint());
      fader.addEventListener('input', () => { cmd.setKitPiece(t.id, k, { volume: +fader.value }); fv.textContent = (+fader.value).toFixed(1); });
      fader.addEventListener('dblclick', () => { store.checkpoint(); cmd.setKitPiece(t.id, k, { volume: 0 }); fader.value = '0'; fv.textContent = '0.0'; });
      const tb = (label: string, key: 'mute' | 'solo') => h('button', { class: `tb tb-${key}${pc[key] ? ' on' : ''}`, 'aria-pressed': String(!!pc[key]), 'aria-label': `${key} ${KIT_NAMES[k]}`, onClick: () => { store.checkpoint(); cmd.setKitPiece(t.id, k, { [key]: !pc[key] }); render(); } }, label);
      return h('div', { class: 'kit-strip' },
        h('div', { class: 'kit-name', style: { borderColor: KIT_COLORS[k] } }, KIT_NAMES[k]),
        h('div', { class: 'kit-gr', title: 'Gain reduction' }, h('span', { class: 'kit-gr-l' }, 'GR'), h('div', { class: 'kit-gr-bar' }, gr), grT),
        h('div', { class: 'kit-slots' }, slots, add),
        h('div', { class: 'kit-fwrap' }, h('div', { class: 'kit-lv' }, lv), fader),
        fv,
        h('div', { class: 'kit-ms' }, tb('M', 'mute'), tb('S', 'solo')),
        !comp ? h('button', { class: 'pw-btn kit-addcomp', onClick: () => cmd.addPlugin(owner, 'comp') }, '+ Comp') : null);
    });
    win.open([head, h('div', { class: 'kit-strips' }, strips), h('div', { class: 'fw-hint' }, 'Tap a compressor to open it (presets for each piece are under the preset menu › Drums). Right-click a slot for more. Double-click a fader to reset it.')]);
  };

  const loop = () => {
    if (!win.isOpen) { raf = 0; return; }
    for (const m of meters) {
      const lvl = cmd.engine.kitLevel(trackId, m.piece), db = Math.max(-60, dbOf(lvl));
      m.lv.style.height = `${(db + 60) / 60 * 100}%`;
      m.lv.classList.toggle('hot', db > -3);
      const id = m.comp(), inst = id ? cmd.engine.plugin(kitOwner(trackId, m.piece), id) : undefined;
      const r = inst?.reduction ? Math.min(0, inst.reduction()) : 0;
      m.gr.style.width = `${Math.min(100, -r / 20 * 100)}%`;
      m.grT.textContent = r < -0.05 ? r.toFixed(1) : '0.0';
    }
    raf = requestAnimationFrame(loop);
  };

  current = render;
  if (!subscribed) {
    subscribed = true;
    store.on(k => {
      if (!win.isOpen || !current || !store.track(trackId)) return;
      if (k === 'structure' || (k === 'fx' && !document.activeElement?.classList.contains('kit-fader'))) current();
    });
  }
  win.onClose = () => { cancelAnimationFrame(raf); raf = 0; current = null; };
  render();
  if (!raf) raf = requestAnimationFrame(loop);
}
