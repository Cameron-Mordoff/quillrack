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

export function fullPath({ name, folder }: Named): string {
  if (!folder) return name;
  const separator = folder.includes('\\') ? '\\' : '/';
  return folder.endsWith(separator) ? folder + name : folder + separator + name;
}
