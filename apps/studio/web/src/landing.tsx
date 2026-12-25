/** The public homepage. Every picture here is drawn or modelled, so it works in light and dark and stays sharp. */
import { useState, type ReactNode } from 'react';
import { Model, SCALES } from './landing-art.js';
import { ThemeSwitch } from './theme-switch.js';
import './landing.css';

type Go = (to: string) => void;

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      {children}
    </svg>
  );
}

const ICONS = {
  plan: <path d="M3 3h18v18H3zM3 12h8M11 3v6M11 14v7M15 12h6" />,
  walk: <path d="M3 11 12 3l9 8v10H3zM10 13v6l5-3z" />,
  city: <path d="M3 21V9h6v12M9 21V3h7v18M16 21v-8h5v8M2 21h20M12 7h1M12 11h1M12 15h1" />,
  brush: <path d="M18 3 9 12l3 3 9-9zM9 12c-3 0-5 2-5 5 0 1.5-1 2.5-2 3 4 1 9 0 10-5z" />,
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  drop: <path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11zM9.5 15a2.5 2.5 0 0 0 2.5 2.5" />,
  file: <path d="M6 2h9l5 5v15H6zM14 2v6h6M9 14l-0 0M9 13h7M9 17h5" />,
  megaphone: <path d="M3 10v4l3 1 2 5h2l-1-4.4L16 18V6L6 9zM19 9a3 3 0 0 1 0 6" />,
};

const STEPS: { title: string; text: string }[] = [
  { title: 'Write what you want', text: 'A room, a home or a township, in English, Hindi, Marathi or Hinglish. Add pictures you like. The assistant asks if something important is missing.' },
  { title: 'Get a checked plan', text: 'A layout engine places every wall, then checks for problems such as blocked exits and cramped rooms. Compare other layouts of the same rooms.' },
  { title: 'Walk through it and change it', text: 'Walk or fly through it, ask for changes in the chat, and go back to an earlier version when you like.' },
];

const OUTPUTS: { icon: ReactNode; title: string; text: string }[] = [
  { icon: ICONS.plan, title: 'Plans and drawings', text: 'Measured plans with room areas, and a PDF drawing set with schedules and a rough cost estimate.' },
  { icon: ICONS.walk, title: 'Walkthrough', text: 'Walk through rooms and streets in the browser, try interior styles, or watch the guided showing.' },
  { icon: ICONS.city, title: 'Townships and cities', text: 'Roads, trains, parks and rides round your buildings, designed from your words and photos.' },
  { icon: ICONS.brush, title: 'Edit and decorate', text: 'Move walls, paint them, and place over 100 pieces of furniture or your own models.' },
  { icon: ICONS.bolt, title: 'Electrical, plumbing, AC', text: 'Cables and pipes routed along the walls and sized by Indian, US or European rules, with quantities.' },
  { icon: ICONS.drop, title: 'City utilities', text: 'Water, sewers, drains, power, streetlights, gas, telecom and waste for a whole layout.' },
  { icon: ICONS.file, title: 'Files for your tools', text: 'DWG and DXF for CAD, IFC for BIM, GLB for 3D, and network files for EPANET, SWMM and pandapower.' },
  { icon: ICONS.megaphone, title: 'Marketing', text: 'Flyers, posts, infographics and videos, with AI pictures or your own photos.' },
];

const AUDIENCES: { title: string; lead: string; points: string[] }[] = [
  { title: 'Architects', lead: 'Get from a client brief to a first option in minutes.', points: ['Compare options before you draw', 'Keep working in CAD or BIM with DWG, DXF and IFC', 'Share a link the client can walk through'] },
  { title: 'Homeowners', lead: 'See your future home before you spend on it.', points: ['Describe it in your own words', 'Walk through it and try interior styles', 'Take a clear plan to your architect'] },
  { title: 'Builders and developers', lead: 'Sell homes before they are built.', points: ['A walkthrough buyers can open on a phone', 'Brochures and videos from the same plan', 'Lay out a township with its roads and services'] },
];

/** Pick a scale and see an example brief and what it becomes. */
function ScaleShowcase() {
  const [chosen, setChosen] = useState(2);
  const scale = SCALES[chosen]!;
  return (
    <div className="showcase">
      <div className="showcase-scales" role="group" aria-label="Examples by size">
        {SCALES.map((s, i) => (
          <button key={s.id} type="button" aria-pressed={i === chosen} onClick={() => setChosen(i)}>
            {s.label}
          </button>
        ))}
      </div>
      <div>
        <p className="showcase-brief" aria-live="polite">
          <span>You write</span>
          {scale.brief}
        </p>
        <Model id={scale.id} />
        <ul className="showcase-gets" aria-label="What you get">
          {scale.gets.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function Landing({ go, brand }: { go: Go; brand: ReactNode }) {
  const start = () => go('/signup');
  return (
    <div className="landing">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-row">
          {brand}
          <nav className="lp-links" aria-label="Sections">
            <a href="#how">How it works</a>
            <a href="#features">What you get</a>
            <a href="#who">Who it is for</a>
          </nav>
          <span className="spacer" />
          <ThemeSwitch />
          <button className="button quiet lp-signin" onClick={() => go('/login')}>
            Sign in
          </button>
          <button className="button primary" onClick={start}>
            Get started
          </button>
        </div>
      </header>

      <main>
        <section className="lp-hero">
          <div className="lp-wrap lp-hero-grid">
            <div>
              <p className="lp-eyebrow">From one room to a whole city</p>
              <h1>
                Write what you want to build. <span>Walk through it before it exists.</span>
              </h1>
              <p className="lp-lede">Describe it in plain words. You get a checked plan, a 3D model you can walk through, drawings, services and the marketing to go with it, all from one design.</p>
              <div className="lp-cta">
                <button className="button primary lp-big" onClick={start}>
                  Get started
                </button>
                <a className="button lp-big" href="#how">
                  See how it works
                </a>
              </div>
            </div>
            <ScaleShowcase />
          </div>
        </section>

        <section id="how" className="lp-section">
          <div className="lp-wrap">
            <p className="lp-eyebrow">How it works</p>
            <h2>From a few sentences to a design you can share</h2>
            <ol className="lp-steps">
              {STEPS.map((step, i) => (
                <li key={step.title}>
                  <span className="step-no" aria-hidden="true">
                    {i + 1}
                  </span>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="features" className="lp-section lp-tinted">
          <div className="lp-wrap">
            <p className="lp-eyebrow">What you get</p>
            <h2>One design. Everything you need from it.</h2>
            <p className="lp-lede">The plan, the 3D view and the brochure come from the same model, so they agree.</p>
            <ul className="lp-cards">
              {OUTPUTS.map((output) => (
                <li key={output.title}>
                  <Icon>{output.icon}</Icon>
                  <h3>{output.title}</h3>
                  <p>{output.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="who" className="lp-section">
          <div className="lp-wrap">
            <p className="lp-eyebrow">Who it is for</p>
            <h2>Made for the people who plan, own and build</h2>
            <ul className="lp-audiences">
              {AUDIENCES.map((audience) => (
                <li key={audience.title}>
                  <h3>{audience.title}</h3>
                  <p className="aud-lead">{audience.lead}</p>
                  <ul>
                    {audience.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="lp-section lp-last">
          <div className="lp-wrap">
            <div className="lp-final">
              <div>
                <h2>Start with a sentence.</h2>
                <p>Describe what you have in mind, and see it take shape.</p>
              </div>
              <button className="button lp-big lp-invert" onClick={start}>
                Get started
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-row">
          {brand}
          <p>Plans, costs, engineering and pictures are early drafts. A licensed professional must check a design before anything is built.</p>
          <ThemeSwitch />
        </div>
      </footer>
    </div>
  );
}
