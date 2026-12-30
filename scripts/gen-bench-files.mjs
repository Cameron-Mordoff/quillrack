// Writes the benchmark files to bench-data/. The content is the same on every machine.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE } from './bench-code.mjs';

const MB = 1024 * 1024;
export const dataDir = fileURLToPath(new URL('../bench-data/', import.meta.url));

let seed = 1;
const random = (max) => (seed = (seed * 48271) % 2147483647) % max;
const pick = (list) => list[random(list.length)];

const record = (id) => ({
  id,
  timestamp: new Date(1767225600000 + id * 1000).toISOString(),
  level: pick(['info', 'info', 'info', 'warning', 'error']),
  host: `srv-${pick(['web', 'sql', 'dc', 'file'])}-${random(40)}`,
  enabled: random(2) === 1,
  durationMs: random(90000) / 100,
  message: `Policy "${pick(['Baseline', 'Kiosk', 'Finance'])}" applied to C:\\Users\\user${random(5000)}`,
  tags: [pick(['intune', 'entra', 'exchange']), `ring-${random(4)}`],
});

function build(size, format, separator) {
  seed = 1;
  const parts = ['['];
  for (let id = 0, length = 1; length < size; id++) {
    const part = (id ? separator : separator.slice(1)) + format(record(id));
    parts.push(part);
    length += part.length;
  }
  return parts.join('') + (separator.endsWith('\n') ? '\n]\n' : ']');
}

function buildCode(size, format) {
  seed = 1;
  const parts = [];
  for (let id = 1, length = 0; length < size; id++) {
    const part = format(id, record(id));
    parts.push(part);
    length += part.length;
  }
  return parts.join('');
}

mkdirSync(join(dataDir, 'code'), { recursive: true });
const pretty = (value) => JSON.stringify(value, null, 2);
for (const size of [2, 5, 10, 50, 100]) writeFileSync(`${dataDir}json-${size}mb.json`, build(size * MB, pretty, ',\n'));
writeFileSync(`${dataDir}one-line-10mb.json`, build(10 * MB, JSON.stringify, ','));
// Just below the limit for colors.
for (const [name, format] of Object.entries(CODE)) writeFileSync(join(dataDir, 'code', name), buildCode(1.99 * MB, format));
writeFileSync(join(dataDir, 'code/code.json'), build(1.99 * MB, pretty, ',\n'));
console.log(`Wrote the files to ${dataDir}`);
