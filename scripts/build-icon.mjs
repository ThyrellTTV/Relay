import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

// Render the favicon itself, so browser, window, installer and tray share one
// source. Native ICO frames keep the baton clear at different Windows DPI sizes.
const root = new URL('../', import.meta.url);
const svg = fs.readFileSync(new URL('public/icon.svg', root), 'utf8');
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const frames = sizes.map(size => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng());
fs.mkdirSync(new URL('build/', root), { recursive: true });
fs.writeFileSync(new URL('build/icon.png', root), frames.at(-1));
const directory = Buffer.alloc(6 + sizes.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
sizes.forEach((size, index) => {
  const entry = 6 + index * 16;
  directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(frames[index].length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += frames[index].length;
});
fs.writeFileSync(new URL('build/icon.ico', root), Buffer.concat([directory, ...frames]));
console.log(`Built Relay PNG and ICO (${sizes.join(', ')}px) from public/icon.svg.`);
