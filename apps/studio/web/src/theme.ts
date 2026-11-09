export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'theme';

/** Storage can be missing or blocked, and the page must still work, so failures mean "follow the system". */
export function readTheme(storage: () => Pick<Storage, 'getItem'> = () => localStorage): ThemeChoice {
  try {
    const saved = storage().getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
}

/** Apply a choice to the page and remember it. "system" leaves the page to the browser's setting. */
export function applyTheme(
  choice: ThemeChoice,
  root: { dataset: DOMStringMap } = document.documentElement,
  storage: () => Pick<Storage, 'setItem' | 'removeItem'> = () => localStorage,
): void {
  if (choice === 'system') delete root.dataset.theme;
  else root.dataset.theme = choice;
  try {
    if (choice === 'system') storage().removeItem(KEY);
    else storage().setItem(KEY, choice);
  } catch {
    // The choice still applies until the page is reloaded.
  }
}
