// Small modal choices.
import { h } from './dom';
import { FloatWin } from './floatwin';

const win = new FloatWin('Multi-channel file', 360);
/** How to bring in a file with more than two channels. */
export function askMultichannel(name: string, n: number): Promise<'split' | 'keep'> {
  return new Promise(res => {
    let done = false;
    const pick = (v: 'split' | 'keep') => { if (done) return; done = true; win.onClose = () => {}; win.close(); res(v); };
    win.onClose = () => pick('split');
    win.open([
      h('div', { class: 'fw-hint' }, `“${name}” has ${n} channels.`),
      h('button', { class: 'pw-btn on', style: { height: '40px' }, onClick: () => pick('split') }, `Split into ${n} mono tracks (one per channel)`),
      h('button', { class: 'pw-btn', style: { height: '40px' }, onClick: () => pick('keep') }, 'Keep as one region (heard as a stereo downmix)'),
      h('div', { class: 'fw-hint' }, n === 6 || n === 8 ? `In a ${n === 6 ? '5.1' : '7.1'} project the split tracks are placed on their speakers automatically.` : 'Each channel becomes its own track you can mix.'),
    ]);
  });
}
