import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyTheme, readTheme } from '../web/src/theme.js';

const memory = (saved: string | null = null) => {
  const data = new Map(saved ? [['theme', saved]] : []);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
};
const blocked = (): never => {
  throw new Error('Storage is blocked.');
};
const page = () => ({ dataset: {} as DOMStringMap });

describe('theme choice', () => {
  it('reads a saved choice, and follows the system for anything else', () => {
    expect(readTheme(() => memory('dark'))).toBe('dark');
    expect(readTheme(() => memory('light'))).toBe('light');
    expect(readTheme(() => memory())).toBe('system');
    expect(readTheme(() => memory('purple'))).toBe('system');
    expect(readTheme(blocked)).toBe('system');
  });

  it('applies and remembers a choice, and forgets it for the system setting', () => {
    const store = memory();
    const root = page();
    applyTheme('dark', root, () => store);
    expect(root.dataset.theme).toBe('dark');
    expect(readTheme(() => store)).toBe('dark');
    applyTheme('system', root, () => store);
    expect(root.dataset.theme).toBeUndefined();
    expect(readTheme(() => store)).toBe('system');
  });

  it('still applies when storage is blocked', () => {
    const root = page();
    applyTheme('light', root, blocked);
    expect(root.dataset.theme).toBe('light');
  });
});

describe('the script that runs before the page paints', () => {
  const script = readFileSync(new URL('../web/public/theme.js', import.meta.url), 'utf8');
  const run = (localStorage: unknown) => {
    const documentElement = page();
    new Function('localStorage', 'document', script)(localStorage, { documentElement });
    return documentElement.dataset.theme;
  };

  it('agrees with the saved choice', () => {
    expect(run(memory('dark'))).toBe('dark');
    expect(run(memory('light'))).toBe('light');
    expect(run(memory('purple'))).toBeUndefined();
    expect(run(memory())).toBeUndefined();
  });

  it('survives blocked storage', () => {
    expect(run({ getItem: blocked })).toBeUndefined();
  });
});

describe('the colour themes', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const variables = (block: string) => new Map([...block.matchAll(/(--[a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
  const light = variables(/:root \{([^}]+)\}/.exec(css)![1]!);
  const followed = variables(/:root:not\(\[data-theme='light'\]\) \{([^}]+)\}/.exec(css)![1]!);
  const chosen = variables(/:root\[data-theme='dark'\] \{([^}]+)\}/.exec(css)![1]!);

  it('chosen dark and system dark are the same colours', () => {
    expect(followed.size).toBeGreaterThan(0);
    expect([...chosen]).toEqual([...followed]);
  });

  it('dark sets every colour that light sets', () => {
    expect([...followed.keys()].sort()).toEqual([...light.keys()].sort());
  });
});
