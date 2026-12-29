import { defaultHighlightStyle } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { DARK } from './highlight-style';

/** The dark `--bg` in app.css. */
const BACKGROUND = '#1e1f22';

/** Relative luminance, from the definition in WCAG 2. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('syntax colors', () => {
  it('has a dark version of every default color, also after an update of CodeMirror', () => {
    const colors = defaultHighlightStyle.specs.flatMap(({ color }) => (typeof color === 'string' ? color : []));
    expect(Object.keys(DARK).toSorted()).toEqual([...new Set(colors)].toSorted());
  });

  it('is readable on the dark background', () => {
    for (const color of Object.values(DARK)) {
      const contrast = (luminance(color) + 0.05) / (luminance(BACKGROUND) + 0.05);
      expect(contrast, color).toBeGreaterThan(7);
    }
  });
});
