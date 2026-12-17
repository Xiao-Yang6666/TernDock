import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { PNG } from 'pngjs';

mkdirSync('icons', { recursive: true });
const original = PNG.sync.read(readFileSync('icons/terndock.png'));
function thumbnail(size) {
  const icon = new PNG({ width: size, height: size });
  const sx = original.width / size,
    sy = original.height / size;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const rgb = [0, 0, 0];
      let alpha = 0,
        count = 0;
      for (let v = Math.round(y * sy); v < Math.round((y + 1) * sy); v++) {
        for (let u = Math.round(x * sx); u < Math.round((x + 1) * sx); u++) {
          const i = 4 * (v * original.width + u);
          const a = original.data[i + 3];
          for (let c = 0; c < 3; c++) rgb[c] += original.data[i + c] * a;
          alpha += a;
          count++;
        }
      }
      icon.data.set(
        [...rgb.map((c) => Math.round(c / (alpha || 1))), Math.round(alpha / count)],
        (y * size + x) * 4,
      );
    }
  return icon;
}
const sizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const frames = sizes.map((size, n) => {
  const png = PNG.sync.write(thumbnail(size));
  const base = 6 + 16 * n;
  header[base] = header[base + 1] = size % 256;
  header.writeUInt16LE(1, base + 4);
  header.writeUInt16LE(32, base + 6);
  header.writeUInt32LE(png.length, base + 8);
  header.writeUInt32LE(offset, base + 12);
  offset += png.length;
  return png;
});
writeFileSync('icons/icon.ico', Buffer.concat([header, ...frames]));
const icon = thumbnail(128);
writeFileSync('icons/icon.png', PNG.sync.write(icon));
mkdirSync('dist', { recursive: true });
copyFileSync('icons/icon.png', 'dist/terndock.png');
copyFileSync('ui/index.html', 'dist/index.html');
await build({ entryPoints: ['ui/app.js'], bundle: true, outfile: 'dist/app.js', target: 'es2022' });
