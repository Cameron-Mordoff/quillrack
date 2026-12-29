import { describe, expect, it } from 'vitest';
import { folderHint, fullPath, untitledName } from './names';

const file = (folder: string | null, name = 'compose.yml') => ({ name, folder });

describe('names', () => {
  it('numbers new files, and fills gaps', () => {
    expect(untitledName([])).toBe('Untitled');
    expect(untitledName(['Untitled', 'Untitled 3'])).toBe('Untitled 2');
  });

  it('shows the folder only for files with the same name', () => {
    const [plex, media, other] = [file('C:\\docker\\plex'), file('/srv/media/'), file('/srv', 'notes.md')];
    const all = [plex, media, other];
    expect(all.map((each) => folderHint(each, all))).toEqual(['plex', 'media', '']);
    expect(folderHint(plex, [plex])).toBe('');
    expect(folderHint(file('/'), all)).toBe('/');
  });

  it('puts a path together with the separator of the system', () => {
    expect(fullPath(file('C:\\docker'))).toBe('C:\\docker\\compose.yml');
    expect(fullPath(file('C:\\'))).toBe('C:\\compose.yml');
    expect(fullPath(file('/srv'))).toBe('/srv/compose.yml');
    expect(fullPath(file(null, 'Untitled'))).toBe('Untitled');
  });
});
