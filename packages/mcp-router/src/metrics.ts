/** F-132: the four metrics the build sheet names, in Prometheus text format. Labels never hold customer data. */

type Labels = Record<string, string>;

const BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];

const HELP = {
  spec_compile_seconds: { type: 'histogram', help: 'Time spent compiling a spec, by phase.' },
  lint_issues_total: { type: 'counter', help: 'Lint issues found, by rule and severity.' },
  render_jobs_total: { type: 'counter', help: 'Finished render and video jobs, by provider and status.' },
  tour_load_seconds: { type: 'histogram', help: 'Time a walkthrough took to become ready in the browser, by preset.' },
} as const;

type MetricName = keyof typeof HELP;

const escapeLabel = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labelText = (labels: Labels) => Object.keys(labels).sort().map((key) => `${key}="${escapeLabel(labels[key]!)}"`).join(',');

export class Metrics {
  private readonly counters = new Map<MetricName, Map<string, number>>();
  private readonly histograms = new Map<MetricName, Map<string, { counts: number[]; sum: number; total: number }>>();

  count(name: MetricName, labels: Labels, by = 1): void {
    const series = this.counters.get(name) ?? new Map<string, number>();
    const key = labelText(labels);
    series.set(key, (series.get(key) ?? 0) + by);
    this.counters.set(name, series);
  }

  observe(name: MetricName, labels: Labels, seconds: number): void {
    const series = this.histograms.get(name) ?? new Map();
    const key = labelText(labels);
    const entry = series.get(key) ?? { counts: BUCKETS.map(() => 0), sum: 0, total: 0 };
    BUCKETS.forEach((bucket, i) => {
      if (seconds <= bucket) entry.counts[i]!++;
    });
    entry.sum += seconds;
    entry.total++;
    series.set(key, entry);
    this.histograms.set(name, series);
  }

  /** Run a compile step and record how long it took, even if it throws. */
  timed<T>(phase: string, work: () => T): T {
    const started = performance.now();
    try {
      return work();
    } finally {
      this.observe('spec_compile_seconds', { phase }, (performance.now() - started) / 1000);
    }
  }

  text(): string {
    const lines: string[] = [];
    for (const name of Object.keys(HELP) as MetricName[]) {
      lines.push(`# HELP ${name} ${HELP[name].help}`, `# TYPE ${name} ${HELP[name].type}`);
      for (const [labels, value] of [...(this.counters.get(name) ?? [])].sort()) lines.push(`${name}{${labels}} ${value}`);
      for (const [labels, entry] of [...(this.histograms.get(name) ?? [])].sort(([a], [b]) => a.localeCompare(b))) {
        const prefix = labels ? `${labels},` : '';
        BUCKETS.forEach((bucket, i) => lines.push(`${name}_bucket{${prefix}le="${bucket}"} ${entry.counts[i]}`));
        lines.push(`${name}_bucket{${prefix}le="+Inf"} ${entry.total}`, `${name}_sum{${labels}} ${entry.sum}`, `${name}_count{${labels}} ${entry.total}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }
}

/** One per process, as Prometheus expects of a server. */
export const metrics = new Metrics();
