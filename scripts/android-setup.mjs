// Run after `tauri android init`: adds the permissions the DAW needs to the generated Android project.
// (src-tauri/gen/ is generated, so this is re-applied whenever the project is re-initialised.)
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const path = 'src-tauri/gen/android/app/src/main/AndroidManifest.xml';
if (!existsSync(path)) { console.error(`${path} not found: run "tauri android init" first`); process.exit(1); }
let xml = readFileSync(path, 'utf8');

const perms = [
  'android.permission.RECORD_AUDIO',          // recording audio tracks (getUserMedia)
  'android.permission.MODIFY_AUDIO_SETTINGS', // low-latency audio / input routing
  'android.permission.WAKE_LOCK',             // keep the screen awake while playing/recording
];
for (const p of perms) {
  if (!xml.includes(`"${p}"`)) xml = xml.replace(/<application/, `<uses-permission android:name="${p}" />\n    <application`);
}
// mic is optional hardware: don't hide the app from tablets without one
if (!xml.includes('android.hardware.microphone')) {
  xml = xml.replace(/<application/, `<uses-feature android:name="android.hardware.microphone" android:required="false" />\n    <application`);
}
// USB host: the app's own USB audio driver (every channel of a digital mixer); open the app when one is plugged in
if (!xml.includes('android.hardware.usb.host')) {
  xml = xml.replace(/<application/, `<uses-feature android:name="android.hardware.usb.host" android:required="false" />\n    <application`);
}
if (!xml.includes('USB_DEVICE_ATTACHED')) {
  xml = xml.replace(/(<activity[^>]*MainActivity[\s\S]*?>)/, `$1
            <intent-filter>
                <action android:name="android.hardware.usb.action.USB_DEVICE_ATTACHED" />
            </intent-filter>
            <meta-data android:name="android.hardware.usb.action.USB_DEVICE_ATTACHED" android:resource="@xml/usb_audio_filter" />`);
}
// tablets: allow split screen / free-form windows
if (!xml.includes('resizeableActivity')) xml = xml.replace(/<application\b/, '<application android:resizeableActivity="true"');

writeFileSync(path, xml);
console.log('AndroidManifest.xml: audio permissions added');

// Full screen (sticky immersive): the status bar and navigation bar are hidden, so taps and drags at the
// top of the app don't pull down the notification shade. A swipe from the edge shows the bars briefly.
const find = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = `${dir}/${f}`;
    if (statSync(p).isDirectory()) { const r = find(p); if (r) return r; }
    else if (f === 'MainActivity.kt') return p;
  }
  return null;
};
const act = find('src-tauri/gen/android/app/src/main/java');
if (!act) { console.error('MainActivity.kt not found'); process.exit(1); }
const pkg = /^package\s+([\w.]+)/m.exec(readFileSync(act, 'utf8'))[1];
const tpl = (name) => readFileSync(`scripts/android/${name}`, 'utf8').replace(/__PKG__/g, pkg);
writeFileSync(act, tpl('MainActivity.kt'));
writeFileSync(`${dirname(act)}/UsbAudioBridge.kt`, tpl('UsbAudioBridge.kt'));
const res = 'src-tauri/gen/android/app/src/main/res/xml';
mkdirSync(res, { recursive: true });
writeFileSync(`${res}/usb_audio_filter.xml`, readFileSync('scripts/android/usb_audio_filter.xml', 'utf8'));
console.log(`${act}: immersive full screen + USB audio bridge; ${res}/usb_audio_filter.xml`);
