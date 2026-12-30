// Writes src-tauri/third-party-licenses.txt: the license texts of everything in the app that others
// made. Help > Third-Party Licenses shows it. With --check nothing is written, and it fails if the
// file is out of date. Always fails if a part has no license text.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));

const output = 'src-tauri/third-party-licenses.txt';
/** Must match deny.toml. */
const targets = ['x86_64-pc-windows-msvc', 'aarch64-apple-darwin', 'x86_64-apple-darwin'];

const read = (path) => readFileSync(path, 'utf8');
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 2 ** 28 });
const saved = (...names) => names.map((name) => read(`scripts/licenses/${name}.txt`));

/** Every license file in a package's own folder. */
const textsIn = (folder) =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(entry.name))
    .map(({ name }) => name)
    .sort()
    .map((name) => read(join(folder, name)));

/** Projects that leave the license text out of their packages. These are copies from their repositories. */
const missingTexts = {
  'https://github.com/dropbox/rust-alloc-no-stdlib': saved('alloc-stdlib'),
  'https://github.com/madsmtm/objc2': saved('objc2'),
  'https://github.com/wravery/webview2-rs': saved('webview2-rs'),
};

/** What ships without being a package of its own. */
const others = [
  {
    name: 'Microsoft Edge WebView2 loader',
    license: 'BSD-3-Clause',
    url: 'https://www.nuget.org/packages/Microsoft.Web.WebView2',
    texts: saved('webview2-loader'),
  },
  {
    name: 'NSIS (Windows installer)',
    license: 'Zlib and others',
    url: 'https://nsis.sourceforge.io',
    texts: saved('nsis'),
  },
  {
    name: 'nsis-tauri-utils (Windows installer)',
    license: 'MIT OR Apache-2.0',
    url: 'https://github.com/tauri-apps/nsis-tauri-utils',
    texts: saved('nsis-tauri-utils'),
  },
];

/** Leaves out tests, build scripts and macros, which are not in the app. Their libraries are. */
function rustPackages() {
  const manifest = ['--manifest-path', 'src-tauri/Cargo.toml', '--locked'];
  const only = targets.flatMap((target) => ['--target', target]);
  const tree = run('cargo', 'tree', ...manifest, ...only, '-e', 'normal,no-proc-macro', '--prefix', 'none', '-f', '{p}');
  const shipped = new Set(tree.split('\n').map((line) => line.split(' ', 2).join(' ')));
  const { packages } = JSON.parse(run('cargo', 'metadata', ...manifest, '--format-version', '1'));
  return packages
    .filter(({ name, version, source }) => source && shipped.has(`${name} v${version}`))
    .map(({ name, version, license, repository, manifest_path }) => {
      const texts = textsIn(dirname(manifest_path));
      const url = `https://crates.io/crates/${name}/${version}`;
      return { name, version, license, url, texts: texts.length ? texts : (missingTexts[repository] ?? []) };
    });
}

/** Rust's standard library is part of every Rust program. Rust comes with a page about its licenses. */
function rustStandardLibrary() {
  const parts = ['adler2', 'cfg-if', 'gimli', 'hashbrown', 'libc', 'memchr', 'miniz_oxide', 'object', 'rustc-demangle'];
  const plain = (html) =>
    html
      .replace(/<[^>]*>/g, '')
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(code))
      .replace(/&(lt|gt|quot|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', amp: '&' })[name]);

  const page = read(join(run('rustc', '--print', 'sysroot').trim(), 'share/doc/rust/COPYRIGHT-library.html'));
  const [, ownFiles] = page.match(/<h2[^>]*>In-tree files<\/h2>(.*?)<h2/s);
  const own = plain(ownFiles).replace(/^\s+/gm, '').replace(/^(File\/Directory|Exceptions):/gm, '\n$&');
  const [version] = run('rustc', '--version').match(/\d\S+/);
  const rust = {
    name: 'Rust standard library',
    version,
    license: 'MIT OR Apache-2.0',
    url: `https://github.com/rust-lang/rust/tree/${version}/library`,
    texts: [...saved('rust'), own],
  };

  const found = [...page.matchAll(/<h3>\S+ (\S+?)-(\d\S*)<\/h3>(.*?)(?=<h3>|$)/gs)]
    .filter(([, name]) => parts.includes(name))
    .map(([, name, version, body]) => ({
      name,
      version,
      license: plain(body.match(/License:<\/b>(.*?)<\/p>/s)[1]).trim(),
      url: `https://crates.io/crates/${name}/${version}`,
      texts: [...body.matchAll(/<pre>(.*?)<\/pre>/gs)].map(([, text]) => plain(text)),
    }));
  const gone = parts.filter((part) => !found.some(({ name }) => name === part));
  if (gone.length) throw new Error(`Not in Rust's license page any more: ${gone.join(', ')}`);
  return [rust, ...found];
}

/** What Vite really puts into the page. package.json cannot tell, because it also lists the build tools. */
async function npmPackages() {
  const { output: files } = await build({ logLevel: 'error', build: { write: false } });
  const names = new Set();
  for (const id of files.flatMap(({ moduleIds = [] }) => moduleIds)) {
    const path = id.replaceAll('\\', '/');
    const name = path.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1] ?? path.match(/^\0(vite)\//)?.[1];
    if (name) names.add(name);
    else if (path.startsWith('\0')) throw new Error(`Unknown origin: ${path.slice(1)}`);
  }
  return [...names].map((name) => {
    const folder = join('node_modules', name);
    const { version, license } = JSON.parse(read(join(folder, 'package.json')));
    // Vite's file goes on with the packages that Vite itself uses. Those stay out of the page.
    const texts = textsIn(folder).map((text) => text.split('# Licenses of bundled dependencies')[0]);
    return { name, version, license, url: `https://www.npmjs.com/package/${name}/v/${version}`, texts };
  });
}

const clean = (text) => text.replace(/^\uFEFF/, '').replace(/[^\S\n]+$/gm, '').replace(/^\n+|\n+$/g, '');

function format(parts) {
  /** Many parts have the same text, apart from its line breaks. */
  const groups = new Map();
  for (const { label, texts } of parts) {
    for (const text of texts.map(clean)) {
      const key = text.replace(/\s+/g, ' ');
      const group = groups.get(key) ?? { text, labels: new Set() };
      group.labels.add(label);
      groups.set(key, group);
    }
  }
  const line = '='.repeat(80);
  const list = parts.map(({ label, license, url }) => `${label}\n    ${license}\n    ${url}`);
  const texts = [...groups.values()].map(
    ({ text, labels }) => `${line}\nThis text belongs to:\n${[...labels].map((label) => `  ${label}\n`).join('')}${line}\n\n${text}`,
  );
  return `THIRD-PARTY LICENSES

Quillrack contains the software below, which others made. This is a list of all of it, followed by
the license texts.

Quillrack uses all of it unmodified. The source code of each part is available at its address in the
list. That includes the parts under the Mozilla Public License 2.0 (MPL-2.0). Where a part offers a
choice of licenses, all of its texts are here.

${list.join('\n')}

${texts.join('\n\n\n')}
`;
}

const unique = new Map();
for (const part of [...rustPackages(), ...rustStandardLibrary(), ...(await npmPackages()), ...others]) {
  const label = [part.name, part.version].filter(Boolean).join(' ');
  // Rust's standard library uses some of the same packages as we do.
  if (!unique.has(label)) unique.set(label, { ...part, label });
}
// Not localeCompare, which can differ between computers.
const parts = [...unique.values()].sort((a, b) => (a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1));

const incomplete = parts.filter(({ license, texts }) => !license || !texts.some((text) => clean(text)));
for (const { label, license, url } of incomplete) console.error(`No license text: ${label} (${license}) ${url}`);
if (incomplete.length) process.exit(1);

const text = format(parts);
if (!process.argv.includes('--check')) {
  writeFileSync(output, text);
  console.log(`Wrote the licenses of ${parts.length} parts to ${output}`);
} else if (read(output) === text) {
  console.log(`${output} is up to date, with ${parts.length} parts.`);
} else {
  console.error(`${output} is out of date. Run "npm run notices" and commit the file.`);
  process.exit(1);
}
