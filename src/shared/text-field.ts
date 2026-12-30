export const isInTextField = () => document.activeElement instanceof HTMLInputElement;

/** Commands such as Undo act on the text field that has the focus, as in every other app. */
export function editTextField(action: 'undo' | 'redo' | 'selectAll'): boolean {
  if (!isInTextField()) return false;
  // Marked as outdated, but it is the only way to reach the undo history of a field.
  document.execCommand(action);
  return true;
}
