/** Fonts in which every letter is as wide as the others. A page cannot ask the system for a list. */
const KNOWN = [
  'Andale Mono',
  'CaskaydiaCove Nerd Font Mono',
  'Cascadia Code',
  'Cascadia Mono',
  'Consolas',
  'Courier New',
  'DejaVu Sans Mono',
  'Fira Code',
  'Fira Mono',
  'FiraCode Nerd Font Mono',
  'Hack',
  'Hack Nerd Font Mono',
  'IBM Plex Mono',
  'Inconsolata',
  'Iosevka',
  'JetBrains Mono',
  'JetBrainsMono Nerd Font Mono',
  'Liberation Mono',
  'Lucida Console',
  'Menlo',
  'MesloLGS NF',
  'Monaco',
  'PT Mono',
  'Roboto Mono',
  'SF Mono',
  'Source Code Pro',
  'Ubuntu Mono',
];

const SAMPLE = 'mmmmmmmmmmlli10O@';

/** Compares the width of a text with what the browser uses if there is no such font. */
export function isInstalled(font: string): boolean {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return true;
  const width = (family: string) => {
    context.font = `72px ${family}`;
    return context.measureText(SAMPLE).width;
  };
  return ['monospace', 'serif'].some((other) => width(`${JSON.stringify(font)}, ${other}`) !== width(other));
}

export const installedFonts = () => KNOWN.filter(isInstalled);
