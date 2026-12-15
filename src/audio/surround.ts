// Surround (5.1 / 7.1): speaker layouts in WAV / SMPTE channel order, a constant-power panner
// (pairwise VBAP between neighbouring speakers, blended towards all speakers as the source nears the
// centre), and the ITU-R BS.775 downmix used to monitor a surround mix on two speakers.
import type { MixFormat } from '../model';

export interface Speaker { name: string; az: number | null } // azimuth in degrees (0 = front, + = right); null = LFE
export const LAYOUTS: Record<Exclude<MixFormat, 'stereo'>, Speaker[]> = {
  // WAV channel order: FL FR FC LFE BL BR (5.1, mask 0x3F)
  '5.1': [{ name: 'L', az: -30 }, { name: 'R', az: 30 }, { name: 'C', az: 0 }, { name: 'LFE', az: null }, { name: 'Ls', az: -110 }, { name: 'Rs', az: 110 }],
  // WAV channel order: FL FR FC LFE BL BR SL SR (7.1, mask 0x63F)
  '7.1': [{ name: 'L', az: -30 }, { name: 'R', az: 30 }, { name: 'C', az: 0 }, { name: 'LFE', az: null }, { name: 'Lrs', az: -150 }, { name: 'Rrs', az: 150 }, { name: 'Lss', az: -90 }, { name: 'Rss', az: 90 }],
};
export const CHANNEL_MASK: Record<number, number> = { 6: 0x3f, 8: 0x63f };
export const channelsOf = (f: MixFormat | undefined) => f === '5.1' ? 6 : f === '7.1' ? 8 : 2;
export const speakersOf = (f: MixFormat | undefined): Speaker[] => f === '5.1' || f === '7.1' ? LAYOUTS[f] : [{ name: 'L', az: -30 }, { name: 'R', az: 30 }];

const wrap = (a: number) => ((a + 540) % 360) - 180;

/** Speaker gains (constant power) for a source at (x, y) in a unit square: x −1 left … 1 right, y 1 front … −1 rear. */
export function panGains(f: MixFormat, x: number, y: number, lfe = 0, lfeOnly = false): number[] {
  const sp = speakersOf(f), n = sp.length;
  const g = new Array(n).fill(0);
  if (lfeOnly) { const i = sp.findIndex(s => s.az == null); if (i >= 0) g[i] = 1; return g; }
  const r = Math.min(1, Math.hypot(x, y));
  const az = r < 1e-4 ? 0 : (Math.atan2(x, y) * 180) / Math.PI;
  // pairwise VBAP (2-D, constant power) between the two speakers around the source direction
  const ring = sp.map((s, i) => ({ i, az: s.az })).filter(s => s.az != null).sort((a, b) => a.az! - b.az!) as { i: number; az: number }[];
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k], b = ring[(k + 1) % ring.length];
    const span = wrap(b.az - a.az) <= 0 ? wrap(b.az - a.az) + 360 : wrap(b.az - a.az);
    const off = wrap(az - a.az) < 0 ? wrap(az - a.az) + 360 : wrap(az - a.az);
    if (off <= span + 1e-9) {
      const t = span ? off / span : 0, th = t * Math.PI / 2;
      g[a.i] = Math.cos(th); g[b.i] = Math.sin(th);
      break;
    }
  }
  // towards the centre the sound spreads over every speaker (power-preserving blend)
  const ringN = ring.length;
  for (const s of ring) g[s.i] = Math.sqrt(r * g[s.i] * g[s.i] + (1 - r) / ringN);
  const lfeIdx = sp.findIndex(s => s.az == null);
  if (lfeIdx >= 0) g[lfeIdx] = Math.max(0, Math.min(1, lfe));
  return g;
}

/** Stereo downmix gains [toLeft, toRight] for each surround channel (ITU-R BS.775, LFE left out). */
export function downmix(f: MixFormat): [number, number][] {
  return speakersOf(f).map(s => {
    if (s.az == null) return [0, 0];
    if (s.az === 0) return [0.7071, 0.7071];
    const side = Math.abs(s.az) > 60 ? (f === '7.1' ? 0.5 : 0.7071) : 1;
    return s.az < 0 ? [side, 0] : [0, side];
  });
}

/** Default panner position for a stereo pan value (front arc). */
export const posFromPan = (pan: number): { x: number; y: number; lfe?: number; lfeOnly?: boolean } => ({ x: Math.max(-1, Math.min(1, pan)), y: 1 });

/** Panner position of a speaker (for placing the channels of a multi-channel file). */
export function speakerPos(f: MixFormat, index: number): { x: number; y: number; lfe?: number; lfeOnly?: boolean } | null {
  const s = speakersOf(f)[index]; if (!s) return null;
  if (s.az == null) return { x: 0, y: 0, lfe: 1, lfeOnly: true };
  const a = (s.az * Math.PI) / 180;
  return { x: Math.sin(a), y: Math.cos(a) };
}
/** Channel names of an N-channel file (WAV order). */
export function channelNames(n: number): string[] {
  if (n === 6) return LAYOUTS['5.1'].map(s => s.name);
  if (n === 8) return LAYOUTS['7.1'].map(s => s.name);
  if (n === 4) return ['L', 'R', 'Ls', 'Rs'];
  return Array.from({ length: n }, (_, i) => `Ch ${i + 1}`);
}

/** Gains for a track in a surround mix: its surround position, or — when it has none yet — its stereo pan
 *  on the front L/R pair (constant power), so a stereo mix turned into surround sounds the same. */
export function trackGains(f: MixFormat, t: { pan: number; spos?: { x: number; y: number; lfe?: number; lfeOnly?: boolean } }): number[] {
  if (t.spos) return panGains(f, t.spos.x, t.spos.y, t.spos.lfe ?? 0, t.spos.lfeOnly);
  const g = new Array(channelsOf(f)).fill(0), th = (Math.max(-1, Math.min(1, t.pan)) + 1) * Math.PI / 4;
  g[0] = Math.cos(th); g[1] = Math.sin(th);
  return g;
}
