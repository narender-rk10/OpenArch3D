import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readDevToolsPort } from '../src/chrome.js';

describe('the DevTools port of our own Chrome', () => {
  let profile: string;
  afterEach(() => rmSync(profile, { recursive: true, force: true }));

  it('is read from the profile Chrome was started with', () => {
    profile = mkdtempSync(join(tmpdir(), 'chrome-port-'));
    expect(readDevToolsPort(profile)).toBeUndefined();
    writeFileSync(join(profile, 'DevToolsActivePort'), '53211\n/devtools/browser/abc\n');
    expect(readDevToolsPort(profile)).toBe(53211);
    writeFileSync(join(profile, 'DevToolsActivePort'), '40001\r\n/devtools/browser/abc\r\n');
    expect(readDevToolsPort(profile)).toBe(40001);
  });

  it('ignores a file that is not finished or not a port', () => {
    profile = mkdtempSync(join(tmpdir(), 'chrome-port-'));
    for (const text of ['', 'abc\n', '0\n', '70000\n']) {
      writeFileSync(join(profile, 'DevToolsActivePort'), text);
      expect(readDevToolsPort(profile)).toBeUndefined();
    }
  });
});
