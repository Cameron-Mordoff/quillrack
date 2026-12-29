/** The encodings offered to the user. `name` is what Rust expects, spelled exactly like this. */
export interface EncodingChoice {
  name: string;
  bom: boolean;
  label: string;
}

const unicode: EncodingChoice[] = [
  { name: 'UTF-8', bom: false, label: 'UTF-8' },
  { name: 'UTF-8', bom: true, label: 'UTF-8 with BOM' },
  { name: 'UTF-16LE', bom: true, label: 'UTF-16 LE with BOM' },
  { name: 'UTF-16BE', bom: true, label: 'UTF-16 BE with BOM' },
];

const legacyNames: [name: string, label: string][] = [
  ['windows-1252', 'Western (Windows-1252)'],
  ['windows-1250', 'Central European (Windows-1250)'],
  ['ISO-8859-2', 'Central European (ISO 8859-2)'],
  ['windows-1251', 'Cyrillic (Windows-1251)'],
  ['KOI8-R', 'Cyrillic (KOI8-R)'],
  ['KOI8-U', 'Cyrillic (KOI8-U)'],
  ['IBM866', 'Cyrillic (DOS 866)'],
  ['windows-1253', 'Greek (Windows-1253)'],
  ['windows-1254', 'Turkish (Windows-1254)'],
  ['windows-1255', 'Hebrew (Windows-1255)'],
  ['windows-1256', 'Arabic (Windows-1256)'],
  ['windows-1257', 'Baltic (Windows-1257)'],
  ['windows-1258', 'Vietnamese (Windows-1258)'],
  ['windows-874', 'Thai (Windows-874)'],
  ['Shift_JIS', 'Japanese (Shift_JIS)'],
  ['EUC-JP', 'Japanese (EUC-JP)'],
  ['GBK', 'Chinese, simplified (GBK)'],
  ['gb18030', 'Chinese, simplified (GB18030)'],
  ['Big5', 'Chinese, traditional (Big5)'],
  ['EUC-KR', 'Korean (EUC-KR)'],
];
const legacy: EncodingChoice[] = legacyNames.map(([name, label]) => ({ name, bom: false, label }));

/** For saving in another encoding. */
export const CONVERT_TO: readonly EncodingChoice[] = [...unicode, ...legacy];

/** For reading a file again. Rust sees for itself whether there is a BOM. */
export const REOPEN_WITH: readonly EncodingChoice[] = [
  { name: 'UTF-8', bom: false, label: 'UTF-8' },
  { name: 'UTF-16LE', bom: false, label: 'UTF-16 LE' },
  { name: 'UTF-16BE', bom: false, label: 'UTF-16 BE' },
  ...legacy,
];

/** What to call a file's encoding. Files can have one that is not offered, such as UTF-16 without a BOM. */
export function encodingLabel(name: string | null, bom: boolean): string {
  if (name === null) return 'Binary';
  const known = CONVERT_TO.find((choice) => choice.name === name && choice.bom === bom);
  return known?.label ?? name.replace(/^UTF-16/, 'UTF-16 ');
}
