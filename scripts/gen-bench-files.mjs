// Writes the benchmark files to bench-data/. The content is the same on every machine.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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

mkdirSync(dataDir, { recursive: true });
const pretty = (value) => JSON.stringify(value, null, 2);
for (const size of [2, 5, 10, 50, 100]) writeFileSync(`${dataDir}json-${size}mb.json`, build(size * MB, pretty, ',\n'));
writeFileSync(`${dataDir}one-line-10mb.json`, build(10 * MB, JSON.stringify, ','));
console.log(`Wrote 6 files to ${dataDir}`);
