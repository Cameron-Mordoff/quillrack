/** Finds the language of a file by its name. */
import { known, LANGUAGES, languageWithId, PLAIN, type Language } from './list';

/** These come before the package's own list. A name that starts with a dot counts as an extension. */
const EXTENSIONS: Record<string, string> = {
  // Without this, their contents would be looked at. Several of them get colors later.
  plain: 'txt text log csv tsv bat cmd tf tfvars hcl bicep bicepparam kql csl gitignore gitattributes dockerignore htaccess',
  ini:
    'ini properties inf reg cnf env url vmx nmconnection editorconfig gitconfig gitmodules npmrc yarnrc pypirc wslconfig ' +
    'pylintrc flake8 coveragerc service timer socket mount automount target path slice network netdev link',
  json:
    'json jsonc json5 jsonl ndjson geojson webmanifest har ipynb tfstate map code-workspace prettierrc eslintrc ' +
    'babelrc swcrc',
  xml:
    'xml xsl xslt xsd svg wsdl rss atom csproj vbproj fsproj vcxproj proj props targets nuspec slnx resx xaml ' +
    'ps1xml psc1 cdxml admx adml msc plist mobileconfig entitlements storyboard xib wsb wxs wxi rdl kml gpx',
  yaml: 'yaml yml eyaml sls cff clang-format clang-tidy yamllint condarc',
  toml: 'toml',
  powershell: 'ps1 psm1 psd1 pssc psrc',
  shell:
    'sh bash zsh ksh ash dash command ebuild envrc bashrc bash_profile bash_aliases bash_logout profile zshrc zprofile ' +
    'zshenv zlogin kshrc',
  dockerfile: 'dockerfile containerfile',
  sql: 'sql ddl dml psql',
  python: 'py pyw pyi',
  ruby: 'rb rake gemspec podspec',
  tcl: 'tcl exp',
  diff: 'diff patch rej',
  http: 'http rest',
  html: 'html htm xhtml hta cshtml razor aspx ascx jsp ejs svelte',
  'vb-net': 'vb vba bas',
  cpp: 'cpp cc cxx hpp hh hxx inl ipp',
  markdown: 'md markdown mkd mdx',
  // Three languages use it. This one is the most common.
  'objective-c': 'm',
};

/**
 * Too many programs use these for something else than the package thinks, so the contents have to tell.
 * Single digits are not manual pages here, but old logs.
 */
const UNCLEAR = ['build', 'cfg', 'config', 'in', 'manifest', 'pro', 'sig', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

const FILES: [RegExp, string][] = [
  [/nginx.*\.conf$/, 'nginx'],
  [/^extensions\.conf$/, 'asterisk'],
  [/^cmakelists\.txt$/, 'cmake'],
  [/^(?:docker|container)file(?:[.-].+)?$/, 'dockerfile'],
  [/^\.env(?:\..+)?$/, 'ini'],
  [/^(?:php|pip|my|smb|wsl|sysctl|sssd|ansible|setup|tox|odbc|odbcinst)\.(?:ini|conf|cfg|cnf)$/, 'ini'],
  [/^(?:pipfile|(?:cargo|poetry|uv|pdm)\.lock)$/, 'toml'],
  [/^(?:composer|pipfile|flake|deno)\.lock$/, 'json'],
  [/^(?:vagrantfile|podfile|brewfile|gemfile|rakefile|fastfile)$/, 'ruby'],
  [/^jenkinsfile(?:[.-].+)?$/, 'groovy'],
  [/^(?:bashrc|bash\.bashrc|profile|zshrc|pkgbuild)$/, 'shell'],
  [/^(?:hosts|makefile|gnumakefile|license|licence|copying|readme|changelog|authors|authorized_keys|known_hosts)$/, 'plain'],
];

const byExtension = new Map<string, Language>();
for (const [id, extensions] of Object.entries(EXTENSIONS)) {
  for (const extension of extensions.split(' ')) byExtension.set(extension, known(id));
}
for (const language of LANGUAGES) {
  for (const extension of language.description?.extensions ?? []) {
    const lower = extension.toLowerCase();
    if (!byExtension.has(lower) && !UNCLEAR.includes(lower)) byExtension.set(lower, language);
  }
}

/** What programs and people add to the name of a copy, or of an example. */
const ADDED =
  /(?:~|[._-](?:bak|backup|old|orig|save|copy|disabled|default|dist|example|sample|template|tmpl|in|new|local|tmp|rpmnew|rpmsave|dpkg-\w+|\d{1,8}))$/;

function exactly(name: string): Language | undefined {
  const file = FILES.find(([pattern]) => pattern.test(name));
  if (file) return known(file[1]);
  // From the longest on, as in `cmake.in`.
  for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
    const language = byExtension.get(name.slice(dot + 1));
    if (language) return language;
  }
  return undefined;
}

/** Undefined if the name says nothing. Plain text means that it certainly is. */
export function byName(name: string): Language | undefined {
  let rest = name.toLowerCase();
  for (;;) {
    const language = exactly(rest);
    if (language) return language;
    const shorter = rest.replace(ADDED, '');
    if (!shorter || shorter === rest) return undefined;
    rest = shorter;
  }
}

/** Names that people and other programs use for a language. */
const ALIASES: Record<string, string> = {
  bat: 'plain',
  conf: 'ini',
  dosbatch: 'plain',
  dosini: 'ini',
  gitconfig: 'ini',
  help: 'plain',
  hcl: 'plain',
  jsonc: 'json',
  make: 'plain',
  makefile: 'plain',
  none: 'plain',
  pwsh: 'powershell',
  systemd: 'ini',
  terraform: 'plain',
  text: 'plain',
};

/** For what a file says about itself. */
export function byLanguageName(name: string): Language | undefined {
  const lower = name.toLowerCase();
  const id = ALIASES[lower];
  if (id) return known(id);
  const language = languageWithId(lower) ?? LANGUAGES.find(({ description }) => description?.alias.includes(lower));
  return language ?? (lower === PLAIN.id ? PLAIN : byExtension.get(lower));
}
