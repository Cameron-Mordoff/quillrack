/** Finds the language that a file says it is in. */
import { byLanguageName } from './by-name';
import { known, type Language } from './list';

/** The program in a line such as `#!/usr/bin/env -S python3 -u`. */
const PROGRAMS: Record<string, string> = {
  ash: 'shell',
  bash: 'shell',
  busybox: 'shell',
  dash: 'shell',
  deno: 'typescript',
  expect: 'tcl',
  groovy: 'groovy',
  ksh: 'shell',
  lua: 'lua',
  node: 'javascript',
  nodejs: 'javascript',
  perl: 'perl',
  php: 'php',
  powershell: 'powershell',
  pwsh: 'powershell',
  pypy: 'python',
  python: 'python',
  rscript: 'r',
  ruby: 'ruby',
  sh: 'shell',
  tclsh: 'tcl',
  wish: 'tcl',
  zsh: 'shell',
};

const STARTS: [RegExp, string][] = [
  [/^<\?php\b/, 'php'],
  [/^<\?xml\s/, 'xml'],
  [/^<!doctype\s+html\b/i, 'html'],
  [/^(?:%YAML\b|#cloud-config\b)/, 'yaml'],
  [/^(?:Windows Registry Editor Version|REGEDIT4)/, 'ini'],
  [/^#requires\s+-/i, 'powershell'],
  [/^#\s*(?:syntax|escape)=\S+$/, 'dockerfile'],
  [/^diff --git\s/, 'diff'],
  [/^-----BEGIN PGP\s/, 'pgp'],
];

function byProgram(line: string): Language | undefined {
  const words = /^#!\s*(.+)$/.exec(line)?.[1]?.split(/\s+/) ?? [];
  // `env` finds the program, and may get options and variables before its name.
  if (/(?:^|\/)env$/.test(words[0] ?? '')) words.shift();
  const program = words.find((word) => !word.startsWith('-') && !word.includes('='));
  const name = program?.split('/').at(-1)?.toLowerCase().replace(/[\d.]+$/, '');
  const id = name && PROGRAMS[name];
  return id ? known(id) : undefined;
}

/** What Vim and Emacs look for, such as `# vim: set ft=yaml :` and `# -*- mode: python -*-`. */
function byModeline(line: string): Language | undefined {
  const vim = /\b(?:vim?|ex):.*\b(?:ft|filetype|syntax)=([\w+#-]+)/.exec(line);
  const emacs = /-\*-\s*(?:[^:;*]+:[^;*]*;\s*)*(?:mode:\s*)?([\w+#-]+)\s*(?:;[^*]*)?-\*-/i.exec(line);
  const name = vim?.[1] ?? emacs?.[1];
  return name ? byLanguageName(name) : undefined;
}

/** Longer lines are data, and would only cost time. */
const WIDTH = 300;

/** `first` and `last` are the first and the last few lines. */
export function byFirstLine(first: readonly string[], last: readonly string[]): Language | undefined {
  const start = (first[0] ?? '').slice(0, WIDTH).trimEnd();
  const id = STARTS.find(([pattern]) => pattern.test(start))?.[1];
  if (id) return known(id);
  const program = byProgram(start);
  if (program) return program;
  for (const line of [...first, ...last]) {
    const language = line.length <= WIDTH ? byModeline(line) : undefined;
    if (language) return language;
  }
  return undefined;
}
