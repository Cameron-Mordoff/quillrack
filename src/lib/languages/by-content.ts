/**
 * Guesses the language of a text. A wrong guess is worse than none, so this knows only what people
 * paste most when they look after computers, and says nothing if it is not sure.
 */
import { known, type Language } from './list';

/** Only this many lines count, and only the start of each. That also keeps every pattern here quick. */
const LINES = 400;
const WIDTH = 300;

interface Sample {
  text: string;
  /** The text goes on after this. */
  isCut: boolean;
  /** Without the empty ones, and without spaces at the end. */
  lines: string[];
}

const has = (lines: readonly string[], pattern: RegExp) => lines.some((line) => pattern.test(line));
const count = (lines: readonly string[], pattern: RegExp) => lines.filter((line) => pattern.test(line)).length;
/** Whether at least `part` of the lines look like this, from 0 to 1. */
const most = (lines: readonly string[], part: number, pattern: RegExp) => count(lines, pattern) >= part * lines.length;

// Formats in which every line has to have a certain form

function isJson({ text, isCut, lines }: Sample): boolean {
  if (!/^\s*(?:\{\s*(?:["}]|\/[/*])|\[\s*(?:["{[\]\d-]|true\b|false\b|null\b|\/[/*]))/.test(text)) return false;
  if (!isCut) {
    try {
      JSON.parse(text);
      return true;
    } catch {
      // One value per line, comments, or a mistake that the colors help to find.
    }
  }
  const part = /^\s*(?:"[^"]*"\s*[:,]?|[{}[\]]+\s*(?:,|$|"[^"]*"\s*:)|-?\d[\d.eE+-]*,?$|(?:true|false|null),?$|\/[/*]|\*)/;
  return most(lines, 0.95, part) && has(lines, /"[^"]*"\s*:/);
}

const HTML = /^(?:html|head|body|div|span|p|a|table|ul|ol|h[1-6]|script|style|form|section|nav|main|header|footer|meta|link|title)$/i;

function markup({ text }: Sample): string | undefined {
  const start = text.replace(/^\s*(?:<!--[^]*?-->\s*)?/, '');
  const name = /^<([a-z_][\w.:-]*)(?:\s[^<>]*)?\/?>/i.exec(start)?.[1];
  // Something like `<server>` is often only a placeholder.
  if (!name || !/<\/[a-z]|\/>/i.test(start)) return undefined;
  return HTML.test(name) ? 'html' : 'xml';
}

const isDiff = ({ lines }: Sample) =>
  // Further down, it could be a manual with an example.
  lines.slice(0, 20).some((line, at) => /^--- \S/.test(line) && /^\+\+\+ \S/.test(lines[at + 1] ?? '') && /^@@ -\d/.test(lines[at + 2] ?? ''));

const isDockerfile = ({ lines }: Sample) =>
  /^(?:FROM\s+\S+(?:\s+AS\s+\S+)?|ARG\s+\w+(?:=.*)?)$/i.test(lines.find((line) => !line.startsWith('#')) ?? '') &&
  has(lines, /^(?:RUN|COPY|ADD|CMD|ENTRYPOINT|WORKDIR|ENV|EXPOSE|USER|LABEL)\s/);

const isNginx = ({ lines }: Sample) =>
  has(lines, /^\s*(?:server|http|events|upstream\s+\S+|location\s.+)\s*\{$/) &&
  count(
    lines,
    /^\s*(?:listen|server_name|server|root|index|include|return|rewrite|try_files|proxy_\w+|ssl_\w+|worker_\w+|access_log|error_log|add_header|keepalive_timeout)\s.*;/,
  ) >= 2;

const COMMENT = /^\s*[#;]/;

function settings({ lines }: Sample): string | undefined {
  const rest = lines.filter((line) => !COMMENT.test(line));
  const section = /^\s*\[{1,2}[^[\]]+\]{1,2}$/;
  const pair = /^\s*["@\w][^=[\]{}()$|]*=/;
  const pairs = rest.filter((line) => pair.test(line));
  const hasSections = has(rest, section);
  // Without sections it could be anything, so the names must not have spaces either.
  if (!hasSections && (rest.length < 3 || !most(rest, 1, /^[\w.-]+\s*=/))) return undefined;
  if (!pairs.length) return undefined;
  // In TOML, every text has quotation marks.
  const isToml = most(pairs, 1, /=\s*(?:["'[{]|[+-]?\d|true$|false$)/) && has(pairs, /=\s*(?:["'[]|\{)/);
  if (isToml && most(rest, 0.95, /^\s*(?:\[|\]|\{|\}|["'\w.-]+\s*=|["'\d])/)) return 'toml';
  return rest.every((line) => section.test(line) || pair.test(line)) ? 'ini' : undefined;
}

function isYaml({ lines }: Sample): boolean {
  const indent = (line: string) => line.length - line.trimStart().length;
  const key = /^(?:\s*- +)*\s*(?:"[^"]*"|'[^']*'|[\w.$/<-][\w.$/<-]*)\s*:(?:\s|$)/;
  let [fits, pairs, deep, isNested, block] = [0, 0, 0, false, -1];
  const rest = lines.filter((line) => !/^\s*#/.test(line));
  for (const [at, line] of rest.entries()) {
    // Any text can follow after `run: |`, as long as it is further to the right.
    if (block >= 0 && indent(line) > block) {
      fits++;
      continue;
    }
    block = /:\s*[|>][+-]?\d?$|^\s*-\s*[|>][+-]?$/.test(line) ? indent(line) : -1;
    const isKey = key.test(line);
    if (isKey || /^\s*-(?:\s|$)|^(?:---|\.\.\.)/.test(line)) fits++;
    if (isKey && !/:$/.test(line)) pairs++;
    const next = rest[at + 1] ?? '';
    if (isKey && (/:$/.test(line) || /^\s*- /.test(line)) && (indent(next) > indent(line) || /^\s*- /.test(next))) isNested = true;
    if (isKey && /:$/.test(line) && indent(next) > indent(line) && !/^\s*- /.test(next)) deep++;
  }
  // Without anything nested, it could as well be a mail or a log.
  return isNested && (pairs >= 2 || (pairs === 1 && deep >= 2)) && fits >= 0.95 * rest.length;
}

// Languages that can only be recognized by what is typical for them

/** What a line may have, how much it says, and whether it is something that others do not have. */
type Sign = [pattern: RegExp, points: number, isTypical?: true];

const VERBS =
  'Add|Clear|Close|Compare|Connect|ConvertFrom|ConvertTo|Copy|Disable|Disconnect|Enable|Enter|Exit|Expand|Export|Find|ForEach|' +
  'Format|Get|Grant|Import|Install|Invoke|Join|Measure|Mount|Move|New|Out|Read|Register|Remove|Rename|Reset|Resolve|Restart|' +
  'Restore|Resume|Revoke|Save|Search|Select|Send|Set|Show|Sort|Split|Start|Stop|Suspend|Sync|Test|Uninstall|Unregister|Update|' +
  'Wait|Where|Write';

const SIGNS: Record<string, Sign[]> = {
  powershell: [
    [new RegExp(`(?:^|[\\s(|;={])(?:${VERBS})-[A-Z][A-Za-z]+\\b`), 2, true],
    [new RegExp(`^\\s*(?:\\$[\\w:]+\\s*=\\s*)?(?:${VERBS})-[A-Z][A-Za-z]+(?:\\s+[-$'"@(|]|$)`), 1],
    [/\s-[A-Z][A-Za-z]+(?:\s|:\$|$)/, 1],
    [/^\s*(?:\[[\w.[\]]+\]\s*)?\$[A-Za-z_][\w:.]*\s*[+-]?=/, 1],
    [/\s-(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|replace|and|or|not)\s/i, 1],
    [/^\s*(?:param\s*\(|\[(?:CmdletBinding|Parameter|OutputType|Alias|Validate\w+)\b|function\s+[A-Za-z]+-[A-Za-z]+)/i, 3, true],
    [/^@\{$/, 4, true],
    [/^\s*(?:\[[\w.[\]]+\]\s*)?\$(?:\{\w+\}|\w+),?$/, 0.5],
    [/^\s*(?:'[^']*'|"[^"]*"),?$|^\s*\w+\s*=\s*(?:['"@$]|\d)/, 0.3],
    [/\$(?:_|PSItem|env:|PSScriptRoot|true\b|false\b|null\b|ErrorActionPreference)/i, 1],
    [/^\s*(?:<#|#>|\.(?:SYNOPSIS|DESCRIPTION|PARAMETER|EXAMPLE)\b)/i, 1],
    [/@[({]/, 1],
    [/^\s*[{(]?[}\])]*,?\s*(?:(?:else|elseif|catch|finally|begin|process|end)\b.*)?$/i, 0.3],
    [/^\s*(?:if|foreach|while|switch|try|else)\s*[({].*[{(]?$/, 0.5],
  ],
  shell: [
    [/^\s*(?:fi|done|esac)\b/, 2, true],
    [/(?:^\s*|;\s*)(?:then|do)$/, 2, true],
    [/\|\s*(?:grep|awk|sed|xargs|sort|uniq|head|tail|cut|tee|wc|jq|bash|sh)\b/, 3, true],
    [/^\s*(?:(?:sudo|apt-get|apt|yum|dnf|systemctl|chmod|chown)\s+\S|export\s+\w+=|set\s+-[a-z])/, 2, true],
    [/^\s*(?:if|elif|while|until)\s+(?:!\s+)?(?:\[|command\b|test\b)/, 2, true],
    [/^\s*(?:curl|wget|docker|kubectl|helm|git|cd|mkdir|rm|cp|mv|cat|echo|printf|ssh|scp|tar|az|aws|npm|pip3?|python3?|source|local|return|exit)\s+\S/, 1],
    [/\s--?[a-z][\w-]*/, 0.5],
    [/^\s*[A-Za-z_]\w*=(?:\S|$)/, 1],
    [/\$(?:\{\w|\(|[A-Za-z_@#?*\d])/, 1],
    [/\s(?:&&|\|\|)\s|\\$/, 1],
    [/^\s*(?:function\s+)?[\w-]+\s*\(\)\s*\{?$/, 1],
    [/^\s*[}\])]+$/, 0.3],
    // Perl, PHP, Tcl and PowerShell have much in common with it, but not these.
    [/[^;];$/, -1],
    [/^\s*\$[\w:]+\s*[+-]?=/, -2],
    [/^\s*(?:if|while|for|foreach|proc)\b.*\{$/, -2],
  ],
  python: [
    [/^\s*(?:async\s+)?def\s+\w+\s*\(.*(?:\)\s*(?:->.*)?:|,|\()$/, 3, true],
    [/^\s*class\s+\w+\s*(?:\(.*\))?:$/, 3, true],
    [/^\s*from\s+[\w.]+\s+import\s+[\w*(]/, 2, true],
    // Kotlin and Swift have the same.
    [/^import\s+[\w.]+(?:\s+as\s+\w+)?(?:,\s*[\w.]+)*$/, 1],
    [/^if\s+__name__\s*==/, 4, true],
    [/^\s*(?:if|elif|for|while|with|except|try|else|finally)\b.*:$/, 1],
    [/\bself\.\w|\bprint\(|\bNone\b|\bTrue\b|\bFalse\b/, 1],
    [/^\s*(?:return|raise|yield|pass|break|continue)\b/, 0.5],
    [/^\s*[A-Za-z_][\w.]*(?:\[[^\]]*\])?\s*[+-]?=\s*\S/, 0.5],
    [/^\s*[A-Za-z_][\w.]*\(.*\)$/, 0.5],
    [/^\s*[}\])]+,?$/, 0.3],
  ],
  sql: [
    [/^\s*(?:insert\s+into|delete\s+from|merge\s+into|update\s+\S+\s+set)\s/i, 3, true],
    [/^\s*(?:create|alter|drop)\s+(?:or\s+(?:replace|alter)\s+)?(?:table|view|index|proc|procedure|function|database|trigger|schema|login|user)\s/i, 4, true],
    [/^\s*(?:\(\s*)?select\s+(?:distinct\s+|top\s*\(?\s*\d+\s*\)?\s+)?(?:\*|[\w.[\]"`]+(?:\s*,|\s+as\s|$|\s+from\s))/i, 2, true],
    [/^\s*declare\s+@\w+/i, 3, true],
    [/\bSELECT\b.*\bFROM\b/, 2],
    [/\bfrom\s+[\w.[\]"`]+(?:\s+(?:as\s+)?\w+)?\s+(?:where|(?:inner|left|right|full|cross)\s+join|join|group\s+by|order\s+by)\b/i, 2],
    [/^\s*(?:from|where|(?:inner|left|right|full|cross)?\s*(?:outer\s+)?join|group\s+by|order\s+by|having|values|set|limit|union|and|or|on|go|begin|end)\b/i, 1],
    [/;$/, 0.5],
    [/^\s*(?:[\w.[\]"`]+(?:\s+as\s+\w+)?|\w+\s+(?:int|bigint|n?varchar|text|date|datetime2?|bit|decimal|boolean|serial)\b.*),?$/i, 0.4],
    [/^\s*[()]+[,;]?$/, 0.3],
  ],
};

/** Languages without colors so far. Others would take some of their lines for their own. */
const NOT_YET = [
  /^\s*@?echo\s+off\b/i,
  /^\s*(?:rem\s|::)/i,
  /^\s*(?:resource|data|variable|provider|module|output|terraform|locals)\s+(?:"[^"]*"\s+){0,2}\{$/,
  /^\s*(?:targetScope\s*=|(?:param|resource|module|output)\s+\w+\s+['\w])/,
  /^\s*\|\s*(?:where|extend|project|summarize|join|take|top)\s/,
];

/** A sentence such as in a mail or a manual. */
const SENTENCE = /^\s*(?:[-*]\s+|\d+[.)]\s+)?[A-Z][\w']*(?:,?\s+[\w'"-]+){3,}[^={}$;]*[.!?:]$/;

/** How many points a language needs, and how much more than the next one. */
const ENOUGH = 4;
const CLEARLY = 1.5;

function bySigns({ lines }: Sample): string | undefined {
  const isComment = /^\s*(?:#(?!requires)|--|\/\/|::)/i;
  const code = lines.filter((line) => !isComment.test(line));
  if (NOT_YET.some((pattern) => has(code, pattern)) || count(code, SENTENCE) > 0.2 * code.length) return undefined;

  const results = Object.entries(SIGNS).map(([id, signs]) => {
    let [points, covered, isTypical] = [0, 0, false];
    for (const line of code) {
      const found = signs.filter(([pattern]) => pattern.test(line));
      if (found.some(([, more]) => more > 0)) covered++;
      isTypical ||= found.some(([, , typical]) => typical);
      points += found.reduce((sum, [, more]) => sum + more, 0);
    }
    return { id, points: isTypical && covered >= 0.5 * code.length ? points : 0 };
  });
  const [first, second] = results.sort((a, b) => b.points - a.points);
  if (!first || first.points < ENOUGH || first.points < CLEARLY * (second?.points ?? 0)) return undefined;
  return first.id;
}

/** `text` is the start of a text. `isCut` says that there is more. */
export function byContent(text: string, isCut = false): Language | undefined {
  const lines = text.split('\n', LINES + 1);
  // The last one may not be complete.
  if (lines.length > 1 && (isCut || lines.length > LINES)) lines.pop();
  const sample = {
    text,
    isCut,
    lines: lines.flatMap((line) => line.slice(0, WIDTH).trimEnd() || []),
  };
  if (!sample.lines.length) return undefined;
  const id =
    (isJson(sample) && 'json') ||
    markup(sample) ||
    (isDiff(sample) && 'diff') ||
    (isDockerfile(sample) && 'dockerfile') ||
    (isNginx(sample) && 'nginx') ||
    settings(sample) ||
    (isYaml(sample) && 'yaml') ||
    bySigns(sample);
  return id ? known(id) : undefined;
}
