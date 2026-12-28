// Fails if an npm package has a license outside docs/decisions/0002-license-policy.md.
import { readFileSync } from 'node:fs';

const allowed = new Set(
  ['0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0', 'ISC', 'MIT', 'Unicode-3.0', 'Unlicense', 'Zlib'],
);
/** MPL-2.0, unmodified, and used only to build. */
const isException = (name, license) => license === 'MPL-2.0' && /^lightningcss(-|$)/.test(name);

/** Handles the simple expressions npm packages use: "MIT", "A OR B", "(A AND B)". */
const passes = (license) =>
  license
    .replace(/[()]/g, '')
    .split(' OR ')
    .some((option) => option.split(' AND ').every((part) => allowed.has(part.trim())));

const lockfile = process.argv[2] ?? 'package-lock.json';
const packages = Object.entries(JSON.parse(readFileSync(lockfile, 'utf8')).packages).filter(([path]) => path !== '');
const rejected = packages
  .map(([path, { license }]) => [path.replace(/^.*node_modules\//, ''), String(license ?? 'none')])
  .filter(([name, license]) => !passes(license) && !isException(name, license));

for (const [name, license] of rejected) console.error(`Not allowed: ${name} (${license})`);
console.log(`Checked ${packages.length} npm packages, ${rejected.length} not allowed.`);
process.exitCode = rejected.length || !packages.length ? 1 : 0;
