/**
 * F-211: the engineering steps of a project. Cost and quantities, approvals and codes, structure, fire
 * safety, lighting, solar and energy, and data, CCTV and security. Each is worked out from the plan, shows
 * its numbers, its checks and the plan with the parts marked on it, and keeps its settings with the project.
 * All of it is preliminary, and the page says so.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { api, type Project } from './api.js';
import { askAssistant } from './ask.js';
import type { EngineeringKind } from './catalog.js';
import type { ReportMark } from './report-marks.js';
import './engineering.css';

const ReportFrame = lazy(() => import('./report-3d.js'));


interface Finding {
  status: 'pass' | 'warn' | 'fail' | 'info';
  rule: string;
  message: string;
  hint?: string;
}
interface Section {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  note?: string;
}
interface Report {
  kind: EngineeringKind;
  title: string;
  summary: { label: string; value: string }[];
  sections: Section[];
  findings: Finding[];
  assumptions: string[];
  legend: { kind: string; label: string; color?: string }[];
  marks?: ReportMark[];
  drawings: { levelId: string; name: string; svg: string }[];
  disclaimer: string;
  data?: any;
  /** F-271: the AI chose what goes in which room; its idea in a sentence. */
  chosen?: string;
}
interface Answer {
  report: Report;
  options: Record<string, unknown>;
  pricingNote?: string;
  /** F-222: where the country's figures came from (the AI), or why the cited set was used instead. */
  source?: string;
  problem?: string;
}

type Field =
  | { key: string; label: string; type: 'number'; hint?: string; min?: number; max?: number; step?: number; unit?: string; /** Shown to the person as a percent, kept as a share. */ percent?: boolean; money?: boolean; placeholder?: string }
  | { key: string; label: string; type: 'select'; options: { value: string; label: string }[]; hint?: string; numeric?: boolean }
  | { key: string; label: string; type: 'check'; hint?: string; fallback: boolean }
  /** F-220: any country the studio knows; the report takes the nearest rule set for it. */
  | { key: string; label: string; type: 'country'; hint?: string };

/** F-271: reports whose layout the AI can choose, and the start of asking for it. */
const LAYOUT_ASK: Partial<Record<EngineeringKind, string>> = {
  fire: 'Choose where the fire detectors and extinguishers go. ',
  lighting: 'Design the lighting for each room. ',
  solar: 'Choose where the solar panels go on the roof. ',
  lowvoltage: 'Choose where the cameras, Wi-Fi, data points and alarm sensors go. ',
};

const COUNTRY_RULES: Field = { key: 'country', label: 'Country rules', type: 'country', hint: 'Every country is checked against the nearest rule set there is: India’s, the US’s, or general international practice. The report names the one used.' };

const KIND: Record<EngineeringKind, { label: string; blurb: string; fields: Field[] }> = {
  cost: {
    label: 'Cost & quantities',
    blurb: 'Quantities taken off the plan and the other engineering steps, priced from rates you can change.',
    fields: [
      { key: 'budget', label: 'Budget', type: 'number', money: true, min: 1, hint: 'What can be spent. The report says if the total is over.' },
      { key: 'contingency', label: 'Contingency', type: 'number', percent: true, min: 0, max: 50, unit: '%', hint: 'Added to the subtotal for what is not yet known.' },
      { key: 'systems', label: 'Include fire, lighting, solar and data systems', type: 'check', fallback: true },
    ],
  },
  codes: {
    label: 'Approvals & codes',
    blurb: 'The plan checked, rule by rule, against typical building rules for the country. Every limit can be replaced with your authority’s.',
    fields: [
      COUNTRY_RULES,
      { key: 'maxFsi', label: 'Floor space index (FSI / FAR) allowed', type: 'number', min: 0.1, step: 0.05, hint: 'From the local rules. Left empty, it is not checked.' },
      { key: 'maxCoverage', label: 'Ground coverage allowed', type: 'number', percent: true, min: 5, max: 100, unit: '%' },
      { key: 'maxHeight', label: 'Height allowed', type: 'number', min: 2, unit: 'm' },
      { key: 'accessible', label: 'Check wheelchair access too', type: 'check', fallback: false },
    ],
  },
  structure: {
    label: 'Structure',
    blurb: 'Columns, beams, slab and footings sized by rule of thumb and the axial formula, with their concrete and steel.',
    fields: [
      { key: 'concrete', label: 'Concrete grade', type: 'select', numeric: true, options: [20, 25, 30, 35, 40].map((n) => ({ value: String(n), label: `M${n}` })) },
      { key: 'steel', label: 'Bar grade', type: 'select', numeric: true, options: [415, 500, 550].map((n) => ({ value: String(n), label: `Fe${n}` })) },
      { key: 'sbc', label: 'Safe bearing capacity of the soil', type: 'number', min: 50, max: 800, unit: 'kN/m²', placeholder: '150', hint: 'From a soil test. 150 is a typical firm soil.' },
      { key: 'maxSpan', label: 'Longest beam span', type: 'number', min: 3, max: 9, step: 0.5, unit: 'm', placeholder: '5' },
    ],
  },
  fire: {
    label: 'Fire safety',
    blurb: 'How far anyone walks to get out, and the detectors, sprinklers, extinguishers and signs placed on the plan.',
    fields: [
      COUNTRY_RULES,
      { key: 'sprinklers', label: 'Sprinklers', type: 'select', options: [{ value: 'auto', label: 'When the rules need them' }, { value: 'on', label: 'Always' }, { value: 'off', label: 'Never' }] },
      { key: 'travelLimit', label: 'Longest walk to an exit', type: 'number', min: 5, max: 120, unit: 'm', hint: 'Left empty, the rule set’s limit for the building’s use.' },
      { key: 'detectorCoverage', label: 'Area one smoke detector covers', type: 'number', min: 20, max: 100, unit: 'm²', placeholder: '60' },
    ],
  },
  lighting: {
    label: 'Lighting design',
    blurb: 'The light each room needs, the luminaires that give it by the lumen method, where they go, and the energy they use.',
    fields: [
      { key: 'lumens', label: 'Light from one luminaire', type: 'number', min: 200, max: 10000, unit: 'lm', placeholder: '1200' },
      { key: 'watts', label: 'Power of one luminaire', type: 'number', min: 2, max: 200, unit: 'W', placeholder: '12' },
      { key: 'hours', label: 'Hours on each day', type: 'number', min: 0.5, max: 24, step: 0.5, unit: 'h', placeholder: '5' },
      { key: 'finish', label: 'Wall and ceiling finish', type: 'select', options: [{ value: 'light', label: 'Light' }, { value: 'medium', label: 'Medium' }, { value: 'dark', label: 'Dark' }] },
      { key: 'tariff', label: 'Price of electricity a kWh', type: 'number', money: true, min: 0, step: 0.01 },
    ],
  },
  solar: {
    label: 'Solar & energy',
    blurb: 'Panels laid on the roof, what they make in a year, and how much of the building’s use the sun covers.',
    fields: [
      { key: 'latitude', label: 'Latitude of the site', type: 'number', min: -60, max: 70, step: 0.5, unit: '°', hint: 'Left empty, a typical value for the country.' },
      { key: 'sunHours', label: 'Peak sun hours a day', type: 'number', min: 1.5, max: 8, step: 0.1, unit: 'h', hint: 'From a solar atlas for the site. Left empty, a typical value.' },
      { key: 'panelWatts', label: 'Power of one panel', type: 'number', min: 200, max: 750, unit: 'W', placeholder: '550' },
      { key: 'roofKeepClear', label: 'Roof kept clear', type: 'number', percent: true, min: 0, max: 80, unit: '%', placeholder: '35', hint: 'For access, tanks and shade.' },
      { key: 'batteryHours', label: 'Battery: hours of evening use to cover', type: 'number', min: 0, max: 24, unit: 'h' },
      { key: 'tariff', label: 'Price of electricity a kWh', type: 'number', money: true, min: 0, step: 0.01 },
      { key: 'costPerKw', label: 'Cost of a system per kW', type: 'number', money: true, min: 0 },
    ],
  },
  lowvoltage: {
    label: 'Data, CCTV & security',
    blurb: 'Data outlets, Wi-Fi, cameras, card readers, a door phone and alarm sensors placed on the plan, with cable lengths.',
    fields: [
      { key: 'apCoverage', label: 'Floor one Wi-Fi access point serves', type: 'number', min: 60, max: 400, unit: 'm²', placeholder: '150' },
      { key: 'cctv', label: 'Cameras', type: 'check', fallback: true },
      { key: 'access', label: 'Card readers on outside doors', type: 'check', fallback: true },
      { key: 'doorphone', label: 'Door phone at the main entrance', type: 'check', fallback: true },
      { key: 'alarm', label: 'Alarm sensors on the ground floor', type: 'check', fallback: true },
      { key: 'retentionDays', label: 'Days of camera footage kept', type: 'number', min: 1, max: 180, unit: 'days', placeholder: '30' },
    ],
  },
};

const NO_MARKS: ReportMark[] = [];
const STATUS_LABEL = { pass: 'Passes', warn: 'Check', fail: 'Fails', info: 'Note' } as const;

/** F-233: a setting as it stands, in words. They are changed by telling the assistant. */
function settingText(f: Field, value: unknown, currency: string, country: (id: string) => string): string {
  if (f.type === 'check') return (typeof value === 'boolean' ? value : f.fallback) ? 'Yes' : 'No';
  if (f.type === 'country') return typeof value === 'string' ? country(value) : 'The project’s country';
  if (f.type === 'select') return f.options.find((o) => o.value === String(value ?? ''))?.label ?? f.options[0]?.label ?? '';
  const unit = f.money ? ` ${currency}` : f.unit ? ` ${f.unit}` : '';
  if (typeof value === 'number') return `${cell(f.percent ? Math.round(value * 1000) / 10 : value)}${unit}`;
  return f.placeholder ? `${f.placeholder}${unit}` : 'Not set';
}

/** What the 3D view shows that its key alone does not say. */
const NOTE_3D: Partial<Record<EngineeringKind, string>> = {
  fire: 'The arrows show the longest way out of each floor.',
  lighting: 'The glow shows where each light falls, not how bright it is.',
  solar: 'Rows are laid across the roof; their real facing is set on site.',
  lowvoltage: 'What hangs on a wall is drawn on the nearest one.',
  structure: 'The columns are drawn at their ground-floor size on every floor.',
  codes: 'Rooms with no rule of their own, such as a balcony or store, are left plain. Site rules are in the list of checks.',
  cost: 'Each amount is before contingency. The frame, paint, wiring and systems are priced in the tables below.',
};
const cell = (v: string | number) => (typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : v);

function csv(report: Report): string {
  const q = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [];
  for (const s of report.sections) {
    lines.push(q(s.title), s.columns.map(q).join(','), ...s.rows.map((r) => r.map(q).join(',')), '');
  }
  return lines.join('\r\n');
}

function Table({ section }: { section: Section }) {
  const numeric = section.columns.map((_, i) => section.rows.length > 0 && section.rows.every((r) => typeof r[i] === 'number'));
  return (
    <section className="eng-section">
      <h3>{section.title}</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {section.columns.map((c, i) => (
                <th key={i} scope="col" className={numeric[i] ? 'num' : ''}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.map((row, r) => (
              <tr key={r}>
                {row.map((v, i) => (
                  <td key={i} className={numeric[i] ? 'num' : /^(Fail|Pass|Check|Note)$/.test(String(v)) ? `verdict ${String(v).toLowerCase()}` : ''}>
                    {cell(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {section.note && <p className="muted small">{section.note}</p>}
    </section>
  );
}

function Rates({ report, own }: { report: Report; own: Record<string, number> }) {
  const rates: { key: string; item: string; unit: string; rate: number }[] = report.data?.rates ?? [];
  const currency: string = report.data?.currency ?? '';
  if (rates.length === 0) return null;
  return (
    <details className="eng-rates card">
      <summary>
        Rates used <span className="muted small">({Object.keys(own).length} of your own, {rates.length - Object.keys(own).length} from the sample list)</span>
      </summary>
      <p className="muted small">Tell the assistant your contractor’s quote for any of these. A rate left alone is the sample rate for the country, which is not a price list.</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Per</th>
              <th scope="col" className="num">
                Rate, {currency}
              </th>
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.key}>
                <td>{r.item}</td>
                <td>{r.unit}</td>
                <td className="num">
                  {cell(own[r.key] ?? r.rate)}
                  {own[r.key] !== undefined && <span className="muted small"> yours</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Overrides({ report, own }: { report: Report; own: Record<string, number> }) {
  const rules = report.data?.ruleSet as Record<string, unknown> | undefined;
  if (!rules) return null;
  const names: Record<string, string> = {
    habitableArea: 'Smallest habitable room, m²', habitableWidth: 'Narrowest habitable room, m', kitchenArea: 'Smallest kitchen, m²', bathroomArea: 'Smallest bathroom, m²',
    ceiling: 'Lowest ceiling, m', light: 'Window area as a share of the floor', corridor: 'Narrowest corridor, m', doorEntry: 'Narrowest entrance door, m', doorInternal: 'Narrowest inside door, m',
    doorBathroom: 'Narrowest bathroom door, m', stair: 'Narrowest stair, m', liftFloors: 'Storeys from which a lift is needed', twoStairsHeight: 'Height above which two stairs are needed, m',
    accessibleDoor: 'Accessible door, clear width, m', accessibleCorridor: 'Accessible corridor, m', accessibleTurn: 'Accessible bathroom turning width, m',
  };
  return (
    <details className="eng-rates card">
      <summary>
        Limits used <span className="muted small">({Object.keys(own).length} changed)</span>
      </summary>
      <p className="muted small">These are typical values. Tell the assistant your authority’s for any that differ.</p>
      <dl className="eng-values">
        {Object.entries(names).map(([key, label]) => {
          const base = rules[key];
          if (typeof base !== 'number') return null;
          return (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                {cell(own[key] ?? base)}
                {own[key] !== undefined && <span className="muted small"> yours</span>}
              </dd>
            </div>
          );
        })}
      </dl>
    </details>
  );
}

export default function EngineeringTab({ project, version, kind, currency, regions = [] }: { project: Project; version: number; kind: EngineeringKind; currency: string; regions?: { id: string; label: string }[] }) {
  const countryName = (id: string) => regions.find((r) => r.id === id)?.label ?? id;
  const meta = KIND[kind];
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The layout is kept with the settings, and is not one.
  const { layout: _layout, ...options } = answer?.options ?? {};
  const own = ((kind === 'cost' ? options['rates'] : kind === 'codes' ? options['override'] : undefined) as Record<string, number> | undefined) ?? {};

  useEffect(() => {
    if (!project.specId) return;
    let live = true;
    setAnswer(null);
    setError(null);
    api<Answer>(`/projects/${project.id}/engineering/${kind}`)
      .then((a) => live && setAnswer(a))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, kind, version]);

  const download = () => {
    if (!answer) return;
    const url = URL.createObjectURL(new Blob([csv(answer.report)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'project'}-${kind}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const report = answer?.report;
  const fails = report?.findings.filter((f) => f.status === 'fail').length ?? 0;
  // F-216: "none failing" next to amber checks read as all clear; the checks to look at are counted too.
  const warns = report?.findings.filter((f) => f.status === 'warn').length ?? 0;
  const tables = (
    <button type="button" className="button small" onClick={download} title="The tables of this step as a spreadsheet file">
      Download tables
    </button>
  );
  const side = report && (
    <>
      <h2>{meta.label}</h2>
      <p className="muted small">{meta.blurb}</p>
      <dl className="eng-summary" aria-label="Summary">
        {report.summary.map((s) => (
          <div key={s.label}>
            <dt>{s.label}</dt>
            <dd>{s.value}</dd>
          </div>
        ))}
      </dl>
      {LAYOUT_ASK[kind] && (
        <section className="eng-layout" aria-label="Layout">
          <h3>{report.chosen ? 'Layout chosen by the AI' : 'Layout by the usual rules'}</h3>
          <p className="small">{report.chosen ?? 'Every room gets what the rules ask for. The assistant can choose what suits each room instead, and the checks stay the same.'}</p>
          <div className="eng-actions">
            <button type="button" className="button small" onClick={() => askAssistant(report.chosen ? `Change the ${meta.label} layout: ` : LAYOUT_ASK[kind]!)}>
              {report.chosen ? 'Change the layout' : 'Choose with the assistant'}
            </button>
            {report.chosen && (
              <button type="button" className="button quiet small" onClick={() => askAssistant(`Put the ${meta.label} layout back to the usual rules.`)}>
                Use the usual rules
              </button>
            )}
          </div>
        </section>
      )}
      <section aria-label="Checks">
        <h3>
          Checks{' '}
          {fails > 0 && <span className="eng-count bad">{fails} to fix</span>}
          {warns > 0 && <span className="eng-count warn">{warns} to check</span>}
          {fails === 0 && warns === 0 && <span className="eng-count good">all passing</span>}
        </h3>
        <ul className="eng-findings">
          {report.findings.map((f, i) => (
            <li key={i} className={`eng-finding ${f.status}`}>
              <span className="eng-tag">{STATUS_LABEL[f.status]}</span>
              <span>
                {f.message}
                {f.hint && f.status !== 'pass' && <span className="muted"> {f.hint}</span>}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );

  return (
    <div className="eng">
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      {!report && !error && <div className="placeholder eng-opening">Working it out from the plan…</div>}
      {report && (
        <Suspense fallback={<div className="placeholder eng-opening">Opening the drawing…</div>}>
          <ReportFrame key={kind} projectId={project.id} version={version} title={meta.label} marks={report.marks ?? NO_MARKS} legend={report.legend} drawings={report.drawings} tools={tables} side={side} {...(NOTE_3D[kind] ? { note: NOTE_3D[kind] } : {})} />
        </Suspense>
      )}

      <p className="notice" role="note">
        Preliminary. {report?.disclaimer ?? 'A licensed engineer must check this before anything is built or filed.'}
      </p>

      {report && (
        <details className="eng-settings card">
          <summary>
            Settings used <span className="muted small">{Object.keys(options).length > 0 ? `${Object.keys(options).length} changed from the defaults` : 'all at their defaults'}</span>
          </summary>
          <div className="eng-form">
            <dl className="eng-values">
              {meta.fields.map((f) => (
                <div key={f.key} title={f.hint}>
                  <dt>{f.label}</dt>
                  <dd>
                    {settingText(f, options[f.key], currency, countryName)}
                    {options[f.key] !== undefined && <span className="muted small"> yours</span>}
                  </dd>
                </div>
              ))}
            </dl>
            {kind === 'cost' && <Rates report={report} own={own} />}
            {kind === 'codes' && <Overrides report={report} own={own} />}
            <div className="eng-actions">
              <button type="button" className="button" onClick={() => askAssistant(`In the ${meta.label} report, set `)}>
                Change a setting
              </button>
              {Object.keys(options).length > 0 && (
                <button type="button" className="button quiet" onClick={() => askAssistant(`Put the ${meta.label} report back to its default settings.`)}>
                  Reset to defaults
                </button>
              )}
            </div>
          </div>
        </details>
      )}

      {report && (
        <>
          {answer?.pricingNote && kind === 'cost' && <p className="notice">{answer.pricingNote}</p>}
          {kind !== 'cost' && (answer?.source || answer?.problem) && (
            <p className="muted small" role="note">
              {answer.source ?? answer.problem}
            </p>
          )}

          {report.sections.map((s) => (
            <Table key={s.title} section={s} />
          ))}

          <section className="eng-section" aria-label="Assumptions">
            <h3>What this assumes</h3>
            <ul className="eng-assume">
              {report.assumptions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
