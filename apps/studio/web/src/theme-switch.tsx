import { useState, type ReactNode } from 'react';
import { applyTheme, readTheme, type ThemeChoice } from './theme.js';

const CHOICES: [ThemeChoice, string, ReactNode][] = [
  [
    'system',
    'Match system',
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>,
  ],
  [
    'light',
    'Light',
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
    </>,
  ],
  ['dark', 'Dark', <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />],
];

export function ThemeSwitch() {
  const [theme, setTheme] = useState(() => readTheme());
  return (
    <div className="theme-switch" role="group" aria-label="Theme">
      {CHOICES.map(([choice, label, icon]) => (
        <button
          key={choice}
          type="button"
          aria-label={label}
          aria-pressed={theme === choice}
          title={label}
          onClick={() => {
            applyTheme(choice);
            setTheme(choice);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {icon}
          </svg>
        </button>
      ))}
    </div>
  );
}
