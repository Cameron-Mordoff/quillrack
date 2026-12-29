// Makes the app's icon files from the three SVGs in src-tauri/icons.
//   npm run icons
// icon.svg is for Windows and documents, icon-macos.svg follows Apple's grid, and icon-small.svg is for 16 to 32 px.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from './harness.mjs';

const icons = join(root, 'src-tauri/icons');
const work = mkdtempSync(join(tmpdir(), 'quillrack-icons-'));

/** Tauri makes every format, including mobile ones, so it works in a temp folder and we take what we need. */
function render(name) {
  const cli = join(root, 'node_modules/@tauri-apps/cli/tauri.js');
  execFileSync(process.execPath, [cli, 'icon', join(icons, `${name}.svg`), '-o', join(work, name)], { stdio: 'ignore' });
  return (file) => join(work, name, file);
}

/** The images in an .ico file, as { width, header, data }. A width of 0 means 256. */
function images(ico) {
  return Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
    const header = Buffer.from(ico.subarray(6 + index * 16, 22 + index * 16));
    const start = header.readUInt32LE(12);
    return { width: header[0] || 256, header, data: ico.subarray(start, start + header.readUInt32LE(8)) };
  });
}

function writeIco(path, list) {
  let offset = 6 + list.length * 16;
  for (const { header, data } of list) {
    header.writeUInt32LE(offset, 12);
    offset += data.length;
  }
  const start = Buffer.from([0, 0, 1, 0, list.length, 0]);
  writeFileSync(path, Buffer.concat([start, ...list.map((image) => image.header), ...list.map((image) => image.data)]));
}

try {
  const [large, small, macos] = ['icon', 'icon-small', 'icon-macos'].map(render);
  copyFileSync(small('32x32.png'), join(icons, '32x32.png'));
  copyFileSync(large('128x128.png'), join(icons, '128x128.png'));
  copyFileSync(large('128x128@2x.png'), join(icons, '128x128@2x.png'));
  copyFileSync(macos('icon.icns'), join(icons, 'icon.icns'));

  const isSmall = ({ width }) => width <= 32;
  const all = [
    ...images(readFileSync(small('icon.ico'))).filter(isSmall),
    ...images(readFileSync(large('icon.ico'))).filter((image) => !isSmall(image)),
  ];
  writeIco(join(icons, 'icon.ico'), all);
  console.log(`icon.ico holds ${all.map((image) => image.width).join(', ')} px`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
