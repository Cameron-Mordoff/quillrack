/** The first of "Untitled", "Untitled 2" and so on that is not taken. */
export function untitledName(taken: readonly string[]): string {
  for (let number = 1; ; number++) {
    const name = number === 1 ? 'Untitled' : `Untitled ${number}`;
    if (!taken.includes(name)) return name;
  }
}

interface Named {
  name: string;
  folder: string | null;
}

/** The name of the folder, if another file has the same name. Otherwise nothing. */
export function folderHint(file: Named, all: readonly Named[]): string {
  if (!file.folder || !all.some((other) => other !== file && other.name === file.name)) return '';
  return file.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? file.folder;
}

/** Leaves out folders in the middle until it is not longer than `limit`. The first and the last one stay. */
export function shortFolder(folder: string, limit: number): string {
  const separator = folder.includes('\\') ? '\\' : '/';
  const parts = folder.split(separator);
  // The start of a path on a server is `\\server\share`, and of one on a Mac `/Users`.
  const start = parts.slice(0, parts[0] ? 1 : folder.startsWith('\\\\') ? 4 : 2);
  const end = parts.slice(start.length);
  const text = () => [...start, '\u2026', ...end].join(separator);
  if (folder.length <= limit || end.length < 2) return folder;
  do end.shift();
  while (end.length > 1 && text().length > limit);
  return text();
}

export function fullPath({ name, folder }: Named): string {
  if (!folder) return name;
  const separator = folder.includes('\\') ? '\\' : '/';
  return folder.endsWith(separator) ? folder + name : folder + separator + name;
}
