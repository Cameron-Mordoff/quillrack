import { describe, expect, it } from 'vitest';
import { CONVERT_TO, encodingLabel, REOPEN_WITH } from './encodings';

describe('encodings', () => {
  it('labels known, unlisted and binary files', () => {
    expect(encodingLabel('UTF-8', true)).toBe('UTF-8 with BOM');
    expect(encodingLabel('windows-1252', false)).toBe('Western (Windows-1252)');
    expect(encodingLabel('UTF-16LE', false)).toBe('UTF-16 LE');
    expect(encodingLabel('macintosh', false)).toBe('macintosh');
    expect(encodingLabel(null, false)).toBe('Binary');
  });

  it('offers every choice once', () => {
    for (const list of [CONVERT_TO, REOPEN_WITH]) {
      expect(new Set(list.map((choice) => choice.label)).size).toBe(list.length);
    }
  });
});
