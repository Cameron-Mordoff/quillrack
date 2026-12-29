// Fails if the version is not the same everywhere, or differs from the tag that is being released.
//   node scripts/check-version.mjs
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));

const versions = {
  'package.json': version,
  'package-lock.json': lock.version,
  'package-lock.json, packages': lock.packages[''].version,
  'src-tauri/Cargo.toml': /^\[package\][^[]*?^version = "([^"]+)"/ms.exec(read('src-tauri/Cargo.toml'))?.[1],
  'src-tauri/Cargo.lock': /^name = "quillrack"\r?\nversion = "([^"]+)"/m.exec(read('src-tauri/Cargo.lock'))?.[1],
  ...(process.env.GITHUB_REF_TYPE === 'tag' && { tag: process.env.GITHUB_REF_NAME?.replace(/^v/, '') }),
};
for (const [place, found] of Object.entries(versions)) console.log(`${place}: ${found}`);
if (Object.values(versions).some((found) => found !== version)) {
  console.error('FAILED: these must all be the same.');
  process.exit(1);
}
