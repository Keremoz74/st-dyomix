// Compressor presets made for each instrument (and each piece of a drum kit), and the rules that pick
// the right one for a track from its instrument / name.
// Values: threshold dB, ratio, attack ms, release ms, knee dB, makeup dB, auto (make-up) 0/1, mix %,
// schpf (side-chain high-pass Hz, 20 = off), detector (0 Peak, 1 RMS), model (0 Clean, 1 VCA, 2 FET, 3 Opto, 4 Vari-Mu), autorel 0/1.
import type { Track } from '../model';

type P = Record<string, number>;
const c = (threshold: number, ratio: number, attack: number, release: number, knee: number, makeup: number, model: number, o: Partial<P> = {}): P =>
  ({ threshold, ratio, attack, release, knee, makeup, auto: 0, mix: 100, schpf: 20, detector: 0, model, autorel: 0, ...o });

export const COMP_PRESETS: Record<string, P> = {
  // ----- drums, piece by piece -----
  'Drums › Kick (Punch)': c(-14, 4, 25, 80, 3, 3, 1),
  'Drums › Kick (Tight Modern)': c(-18, 6, 8, 60, 2, 5, 2),
  'Drums › Snare (Crack)': c(-18, 5, 3, 90, 3, 5, 2, { schpf: 80 }),
  'Drums › Snare (Fat)': c(-16, 4, 12, 140, 6, 4, 1, { schpf: 80 }),
  'Drums › Toms': c(-18, 3.5, 15, 150, 6, 3, 1, { schpf: 60 }),
  'Drums › Hi-Hat': c(-20, 2.5, 2, 60, 6, 2, 0, { schpf: 300 }),
  'Drums › Crash / Cymbals': c(-22, 2, 10, 250, 10, 2, 3, { schpf: 400, detector: 1 }),
  'Drums › Ride': c(-20, 2.5, 8, 200, 8, 2, 0, { schpf: 300 }),
  'Drums › Percussion': c(-18, 3, 5, 100, 6, 3, 0, { schpf: 150 }),
  'Drums › Bus Glue': c(-20, 2, 30, 150, 6, 2, 1, { schpf: 90, detector: 1, autorel: 1 }),
  'Drums › Parallel Smash': c(-32, 10, 1, 60, 0, 10, 2, { mix: 35 }),
  'Drums › Room Crush': c(-30, 12, 0.5, 80, 0, 12, 2, { mix: 60 }),
  // ----- bass -----
  'Bass › DI (Smooth)': c(-20, 4, 15, 120, 6, 4, 3, { detector: 1, autorel: 1 }),
  'Bass › Pick (Punch)': c(-18, 6, 5, 80, 3, 5, 2),
  'Bass › Slap': c(-16, 8, 1, 60, 2, 6, 2),
  'Bass › Synth Bass': c(-16, 3, 10, 100, 4, 3, 1),
  // ----- guitars -----
  'Guitar › Clean Electric': c(-20, 3, 12, 150, 8, 3, 3, { schpf: 80 }),
  'Guitar › Distorted Electric': c(-14, 2, 20, 200, 6, 1, 0, { schpf: 100 }),
  'Guitar › Acoustic': c(-22, 3, 10, 180, 8, 3, 3, { schpf: 90, detector: 1, autorel: 1 }),
  'Guitar › Funk / Strum Sustain': c(-24, 6, 2, 150, 3, 6, 2),
  // ----- keys -----
  'Keys › Piano': c(-22, 2.5, 20, 250, 10, 2.5, 3, { schpf: 40, detector: 1, autorel: 1 }),
  'Keys › Electric Piano': c(-20, 3, 15, 200, 8, 3, 1),
  'Keys › Organ': c(-18, 2, 30, 300, 10, 2, 4, { detector: 1 }),
  'Keys › Mallets / Pluck': c(-18, 3, 5, 100, 6, 3, 0),
  // ----- orchestral -----
  'Orchestral › Strings': c(-24, 2, 40, 400, 12, 2, 3, { detector: 1, autorel: 1 }),
  'Orchestral › Choir / Voices': c(-22, 2.5, 25, 300, 10, 2.5, 3, { detector: 1 }),
  'Orchestral › Brass': c(-18, 3, 10, 150, 6, 3, 2, { schpf: 120 }),
  'Orchestral › Saxophone': c(-20, 3.5, 8, 140, 6, 3.5, 2, { schpf: 120 }),
  'Orchestral › Woodwinds / Flute': c(-22, 2.5, 15, 200, 8, 2.5, 3, { schpf: 150 }),
  // ----- vocals -----
  'Vocal › Lead (Upfront)': c(-20, 4, 5, 80, 6, 5, 2, { schpf: 100 }),
  'Vocal › Lead (Smooth)': c(-22, 3, 10, 300, 10, 4, 3, { schpf: 100, detector: 1, autorel: 1 }),
  'Vocal › Backing Vocals': c(-24, 5, 10, 150, 8, 4, 3, { schpf: 150 }),
  'Vocal › Rap / Spoken': c(-16, 6, 2, 60, 3, 5, 2, { schpf: 120 }),
  'Vocal › Podcast / Voice-Over': c(-24, 4, 8, 150, 8, 6, 1, { schpf: 90, detector: 1, autorel: 1 }),
  // ----- synths -----
  'Synth › Lead': c(-16, 3, 10, 120, 4, 3, 1),
  'Synth › Pad': c(-24, 2, 50, 500, 12, 2, 4, { detector: 1 }),
  'Synth › Pumping (Sidechain Feel)': c(-28, 8, 1, 180, 0, 6, 1),
  // ----- buses -----
  'Bus › Mix Bus Glue': c(-12, 2, 30, 200, 6, 1, 1, { schpf: 60, detector: 1, autorel: 1 }),
  'Bus › Mastering (Gentle)': c(-10, 1.5, 30, 300, 10, 1, 4, { schpf: 40, detector: 1, autorel: 1 }),
  'Bus › Parallel (New York)': c(-30, 8, 3, 100, 0, 10, 2, { mix: 40 }),
  // ----- general -----
  'General › Gentle Leveling': c(-20, 2, 20, 250, 10, 2, 3, { detector: 1, autorel: 1 }),
  'General › Transparent': c(-18, 3, 10, 150, 6, 0, 0, { auto: 1 }),
};

// ---------- drum kit pieces ----------
export type KitPiece = 'kick' | 'snare' | 'hihat' | 'tom1' | 'tom2' | 'tom3' | 'crash' | 'ride' | 'perc';
export const KIT_PIECES: KitPiece[] = ['kick', 'snare', 'hihat', 'tom1', 'tom2', 'tom3', 'crash', 'ride', 'perc'];
export const KIT_NAMES: Record<KitPiece, string> = { kick: 'Kick', snare: 'Snare', hihat: 'Hi-Hat', tom1: 'High Tom', tom2: 'Mid Tom', tom3: 'Floor Tom', crash: 'Crash', ride: 'Ride', perc: 'Percussion' };
export const KIT_COLORS: Record<KitPiece, string> = { kick: '#ff6b6b', snare: '#ffb347', hihat: '#f7d154', tom1: '#6fdc8c', tom2: '#55d6be', tom3: '#4c9aff', crash: '#c792ea', ride: '#b39ddb', perc: '#9aa0aa' };
export const KIT_PRESET: Record<KitPiece, string> = {
  kick: 'Drums › Kick (Punch)', snare: 'Drums › Snare (Crack)', hihat: 'Drums › Hi-Hat', tom1: 'Drums › Toms', tom2: 'Drums › Toms', tom3: 'Drums › Toms',
  crash: 'Drums › Crash / Cymbals', ride: 'Drums › Ride', perc: 'Drums › Percussion',
};
/** General MIDI drum note → kit piece. */
export function pieceOf(note: number): KitPiece {
  switch (note) {
    case 35: case 36: return 'kick';
    case 37: case 38: case 39: case 40: return 'snare';
    case 42: case 44: case 46: return 'hihat';
    case 48: case 50: return 'tom1';
    case 45: case 47: return 'tom2';
    case 41: case 43: return 'tom3';
    case 49: case 52: case 55: case 57: return 'crash';
    case 51: case 53: case 59: return 'ride';
    default: return 'perc';
  }
}
/** Kit-wide styles: one compressor setting per piece. */
export const KIT_STYLES: Record<string, Partial<Record<KitPiece, string>>> = {
  'Studio (balanced)': {},
  'Rock (punchy)': { kick: 'Drums › Kick (Punch)', snare: 'Drums › Snare (Fat)' },
  'Modern Pop / Metal (tight)': { kick: 'Drums › Kick (Tight Modern)', snare: 'Drums › Snare (Crack)' },
  'Jazz (natural)': { kick: 'General › Gentle Leveling', snare: 'General › Gentle Leveling', hihat: 'General › Gentle Leveling', crash: 'General › Gentle Leveling', ride: 'General › Gentle Leveling', tom1: 'General › Gentle Leveling', tom2: 'General › Gentle Leveling', tom3: 'General › Gentle Leveling' },
};

// ---------- choosing a preset for a track ----------
const L = 'a-z0-9çğıöşü';
/** Word match: short words (≤3 letters) must be whole words, longer ones may start a word ("vocal" in "vocals"). */
const has = (s: string, ...w: string[]) => w.some(x => {
  const e = x.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^${L}])${e}${e.length <= 3 ? `($|[^${L}])` : ''}`).test(s);
});
/** The compressor preset that suits a track (by its instrument, then its name). */
export function compPresetFor(t: Track): string {
  const n = t.name.toLowerCase();
  const i = t.instrument;
  if (t.kind === 'aux') return has(n, 'drum', 'davul') ? 'Drums › Parallel Smash' : 'Bus › Mix Bus Glue';
  if (t.kind === 'folder') return has(n, 'drum', 'davul', 'bateri') ? 'Drums › Bus Glue' : 'Bus › Mix Bus Glue';
  // names first for audio tracks (vocals, guitars…), instruments for instrument tracks
  if (has(n, 'kick', 'bd', 'bass drum', 'kik')) return 'Drums › Kick (Punch)';
  if (has(n, 'snare', 'trampet', 'sn')) return 'Drums › Snare (Crack)';
  if (has(n, 'hat', 'hh')) return 'Drums › Hi-Hat';
  if (has(n, 'tom')) return 'Drums › Toms';
  if (has(n, 'overhead', 'oh', 'cymbal', 'crash', 'zil')) return 'Drums › Crash / Cymbals';
  if (has(n, 'ride')) return 'Drums › Ride';
  if (has(n, 'room')) return 'Drums › Room Crush';
  if (has(n, 'drum', 'davul', 'bateri', 'kit', 'beat')) return 'Drums › Bus Glue';
  if (has(n, 'rap')) return 'Vocal › Rap / Spoken';
  if (has(n, 'back', 'bvox', 'bgv', 'choir', 'koro', 'vokal 2')) return 'Vocal › Backing Vocals';
  if (has(n, 'vocal', 'vox', 'vokal', 'voice', 'ses', 'sing', 'lead v')) return 'Vocal › Lead (Upfront)';
  if (has(n, 'podcast', 'speech', 'konuşma', 'narr')) return 'Vocal › Podcast / Voice-Over';
  if (has(n, 'slap')) return 'Bass › Slap';
  if (has(n, 'synth bass', 'sub')) return 'Bass › Synth Bass';
  if (has(n, 'bass', 'bas')) return 'Bass › DI (Smooth)';
  if (has(n, 'acoustic', 'akustik', 'ac', 'nylon', 'saz', 'bağlama', 'baglama', 'ud', 'oud')) return 'Guitar › Acoustic';
  if (has(n, 'dist', 'drive', 'crunch', 'metal')) return 'Guitar › Distorted Electric';
  if (has(n, 'gtr', 'guitar', 'gitar')) return 'Guitar › Clean Electric';
  if (has(n, 'piano', 'piyano')) return 'Keys › Piano';
  if (has(n, 'rhodes', 'e-piano', 'epiano', 'wurli')) return 'Keys › Electric Piano';
  if (has(n, 'organ', 'org')) return 'Keys › Organ';
  if (has(n, 'string', 'yaylı', 'keman', 'violin', 'cello', 'viola')) return 'Orchestral › Strings';
  if (has(n, 'sax')) return 'Orchestral › Saxophone';
  if (has(n, 'brass', 'trumpet', 'trompet', 'horn', 'trombone')) return 'Orchestral › Brass';
  if (has(n, 'flute', 'flüt', 'ney', 'clarinet', 'klarnet', 'oboe')) return 'Orchestral › Woodwinds / Flute';
  if (has(n, 'pad')) return 'Synth › Pad';
  if (has(n, 'lead', 'synth')) return 'Synth › Lead';
  if (i) {
    if (i.type === 'drums') return 'Drums › Bus Glue';
    if (i.type === 'epiano') return 'Keys › Electric Piano';
    if (i.type === 'organ') return 'Keys › Organ';
    if (i.type === 'synth') return /pad|string/i.test(i.preset) ? 'Synth › Pad' : /bass/i.test(i.preset) ? 'Bass › Synth Bass' : 'Synth › Lead';
    if (i.type === 'gm') {
      const p = Math.round(i.params.program ?? 0);
      if (p >= 128) return 'Drums › Bus Glue';
      if (p <= 5) return 'Keys › Piano';
      if (p <= 7) return 'Keys › Electric Piano';
      if (p <= 15) return 'Keys › Mallets / Pluck';
      if (p <= 23) return 'Keys › Organ';
      if (p <= 25) return 'Guitar › Acoustic';
      if (p <= 28) return 'Guitar › Clean Electric';
      if (p <= 31) return 'Guitar › Distorted Electric';
      if (p <= 35) return 'Bass › DI (Smooth)';
      if (p <= 37) return 'Bass › Slap';
      if (p <= 39) return 'Bass › Synth Bass';
      if (p <= 47) return 'Orchestral › Strings';
      if (p <= 51) return 'Orchestral › Strings';
      if (p <= 55) return 'Orchestral › Choir / Voices';
      if (p <= 63) return 'Orchestral › Brass';
      if (p <= 67) return 'Orchestral › Saxophone';
      if (p <= 79) return 'Orchestral › Woodwinds / Flute';
      if (p <= 87) return 'Synth › Lead';
      if (p <= 95) return 'Synth › Pad';
      if (p <= 103) return 'Synth › Pad';
      if (p <= 111) return 'Guitar › Acoustic';
      if (p <= 119) return 'Drums › Percussion';
      return 'General › Gentle Leveling';
    }
  }
  return 'General › Gentle Leveling';
}
