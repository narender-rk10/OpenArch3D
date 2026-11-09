import { describe, expect, it } from 'vitest';
import { Metrics } from '../src/metrics.js';

/** A strict reading of Prometheus text format: every line is a comment or a well-formed sample. */
const SAMPLE = /^[a-z_:][a-z0-9_:]*(\{[a-zA-Z_][a-zA-Z0-9_]*="(\\.|[^"\\])*"(,[a-zA-Z_][a-zA-Z0-9_]*="(\\.|[^"\\])*")*\})? -?[0-9.e+-]+$/;
const COMMENT = /^# (HELP|TYPE) [a-z_:][a-z0-9_:]* .+$/;

describe('F-132 metrics', () => {
  it('returns valid Prometheus text for all four metrics', () => {
    const metrics = new Metrics();
    metrics.observe('spec_compile_seconds', { phase: '2d' }, 0.2);
    metrics.count('lint_issues_total', { rule: 'room.minArea', severity: 'error' }, 2);
    metrics.count('render_jobs_total', { provider: 'blender', status: 'succeeded' });
    metrics.observe('tour_load_seconds', { preset: 'desktop' }, 3);
    const text = metrics.text();
    for (const line of text.trimEnd().split('\n')) expect(line, line).toMatch(line.startsWith('#') ? COMMENT : SAMPLE);
    for (const name of ['spec_compile_seconds', 'lint_issues_total', 'render_jobs_total', 'tour_load_seconds']) expect(text).toContain(`# TYPE ${name} `);
    expect(text).toContain('lint_issues_total{rule="room.minArea",severity="error"} 2');
  });

  it('counts each sample into every bucket at or above it', () => {
    const metrics = new Metrics();
    metrics.observe('tour_load_seconds', { preset: 'mobile' }, 0.3);
    const text = metrics.text();
    expect(text).toContain('tour_load_seconds_bucket{preset="mobile",le="0.25"} 0');
    expect(text).toContain('tour_load_seconds_bucket{preset="mobile",le="0.5"} 1');
    expect(text).toContain('tour_load_seconds_bucket{preset="mobile",le="+Inf"} 1');
    expect(text).toContain('tour_load_seconds_count{preset="mobile"} 1');
  });

  it('escapes label values, so a strange rule id cannot break the format', () => {
    const metrics = new Metrics();
    metrics.count('lint_issues_total', { rule: 'a"b\\c\nd', severity: 'error' });
    expect(metrics.text()).toContain('rule="a\\"b\\\\c\\nd"');
  });

  it('records time even when the step throws', () => {
    const metrics = new Metrics();
    expect(() =>
      metrics.timed('pdf', () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(metrics.text()).toContain('spec_compile_seconds_count{phase="pdf"} 1');
  });
});
