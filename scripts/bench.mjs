// Measures the harness build. Run one scenario at a time, with the PC idle and the window visible.
//   npm run bench -- startup [runs]
//   npm run bench -- session <file in bench-data> [runs] [--plain] [--tabs=<n>]
//   npm run bench -- open   <file in bench-data> [runs] [--plain] [--tabs=<n>]
//   npm run bench -- reload <file in bench-data> [runs] [--plain]
//   npm run bench -- search <file in bench-data> [runs] [--plain]
//   npm run bench -- typing <file in bench-data> [--plain] [--pace=<ms>] [--parse-ahead]
//   npm run bench -- languages
// session starts the app with tabs from last time.
// reload adds a line to the file while it is open.
// search finds text, types with the search bar open, and replaces everything.
// typing picks the language itself if the file is too long to get colors by default.
// languages types at the end of a 2 MB file in each common language.
// --plain renames the file to .txt, which turns the colors off.
// --tabs opens the file that many times, each in its own tab, and measures the last one.
// --pace waits after each character. 33 is a held-down key; the default is one per frame.
// --parse-ahead finishes parsing the file before typing starts.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import { basename, join, parse } from 'node:path';
import { launch, prepare, remove, root, runScenario } from './harness.mjs';

const flags = process.argv.slice(2).filter((arg) => arg.startsWith('--'));
const [kind, ...rest] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const plain = flags.includes('--plain');
const pace = Number(flags.find((flag) => flag.startsWith('--pace='))?.slice(7) ?? 0);
const tabs = Number(flags.find((flag) => flag.startsWith('--tabs='))?.slice(7) ?? 1);
const needsFile = !['startup', 'languages'].includes(kind);
const source = needsFile ? rest.shift() : null;
const runs = Number(rest[0] ?? { startup: 10, session: 5, open: 3, reload: 1, search: 1, typing: 1, languages: 1 }[kind]);
if (!['startup', 'session', 'open', 'reload', 'search', 'typing', 'languages'].includes(kind) || (needsFile && !source)) {
  console.error('Usage: npm run bench -- startup | session <file> | open <file> | reload <file> | search <file> | typing <file> | languages. See scripts/bench.mjs.');
  process.exit(2);
}

/** Every process on a Mac as [pid, memory in MB, name]. `top` reports the same figure as Activity Monitor. */
function macProcesses() {
  const scale = { B: 1 / 2 ** 20, K: 1 / 1024, M: 1, G: 1024 };
  return execFileSync('top', ['-l', '1', '-stats', 'pid,mem,command'])
    .toString()
    .split('\n')
    .map((line) => /^(\d+)\*?\s+(\d+)([BKMG])[+-]?\s+(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map(([, pid, size, unit, name]) => [Number(pid), size * scale[unit], name]);
}

/** The web view's processes belong to the system, so the only link to the app is that they are new. */
function macMemory(appPid, before) {
  const ours = macProcesses().filter(([pid, , name]) => pid === appPid || (/WebKit/.test(name) && !before.has(pid)));
  return { processes: ours.length, private: Math.round(ours.reduce((sum, [, mb]) => sum + mb, 0)) };
}

/**
 * Memory of the app and its WebView2 processes, in MB.
 * WebView2 processes are not children of the app, but their command lines name it.
 * Peaks are added up per process, so the total is an upper bound.
 */
function windowsMemory() {
  const script = `$p = Get-CimInstance Win32_Process -Filter "Name='quillrack-harness.exe' OR (Name='msedgewebview2.exe' AND CommandLine LIKE '%quillrack-harness.exe%')"
    @{ processes = @($p).Count
       peakWorkingSet = [math]::Round(($p | measure PeakWorkingSetSize -Sum).Sum / 1KB)
       private = [math]::Round(($p | measure PrivatePageCount -Sum).Sum / 1MB) } | ConvertTo-Json -Compress`;
  return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', script]).toString());
}

/** Combines the runs by taking the median of every number. */
function median(reports) {
  const first = reports[0];
  if (typeof first === 'number') {
    const sorted = reports.toSorted((a, b) => a - b);
    return Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10;
  }
  if (typeof first !== 'object' || first === null) return first;
  return Object.fromEntries(Object.keys(first).map((key) => [key, median(reports.map((report) => report[key]))]));
}

const name = source && (plain ? `${parse(source).name}.txt` : basename(source));
const copies = Array.from({ length: source ? tabs : 0 }, (_, index) => (index ? `${index + 1}-${name}` : name));
const files = Object.fromEntries(
  kind === 'languages'
    ? readdirSync(join(root, 'bench-data/code')).map((name) => [name, join(root, 'bench-data/code', name)])
    : copies.map((copy) => [copy, join(root, 'bench-data', source)]),
);
const reports = [];

/** Opens the files once, and then measures the starts after that. */
async function measureSessions() {
  const dir = prepare(files);
  try {
    const steps = [{ command: 'file.open' }];
    const first = await launch(dir, { kind: 'session', steps, pick: [copies.join('|')] });
    await first.ended().finally(first.stop);
    for (let run = 0; run < runs; run++) {
      const { report, stop } = await launch(dir, { kind: 'startup' });
      await stop();
      check(report);
    }
  } finally {
    remove(dir);
  }
}

function check({ visible, focused, ...report }) {
  if (!visible || !focused) throw new Error('The window was hidden or lost focus, so the timing is not valid');
  reports.push(report);
}

if (kind === 'session') await measureSessions();
for (let run = 0; run < runs && kind !== 'session'; run++) {
  const mac = process.platform === 'darwin';
  const before = new Set(mac && kind === 'open' ? macProcesses().map(([pid]) => pid) : []);
  const scenario = { kind, pace, parseAhead: flags.includes('--parse-ahead') };
  check(
    await runScenario(scenario, files, (_dir, pid) =>
      kind === 'open' ? { memoryMb: mac ? macMemory(pid, before) : windowsMemory() } : {},
    ),
  );
}

const startups = reports.map((report) => report.startup);
const summary = {
  scenario: [kind, source, ...flags].filter(Boolean).join(' '),
  runs,
  machine: `${os.cpus()[0].model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB, ${os.version()} ${os.release()}`,
  ...(['startup', 'session'].includes(kind) && { fastest: Math.min(...startups), slowest: Math.max(...startups) }),
  median: median(reports),
};
console.log(JSON.stringify(summary, null, 2));
