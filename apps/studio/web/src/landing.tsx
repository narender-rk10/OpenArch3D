/** The public homepage. Every picture here is drawn, so it works in light and dark and stays sharp. */
import type { ReactNode } from 'react';
import { ThemeSwitch } from './theme-switch.js';
import './landing.css';

type Go = (to: string) => void;

/** A two-bedroom plan, drawn at 20 px to the metre. */
export function FloorPlanArt() {
  return (
    <svg className="fp" viewBox="0 0 320 228" role="img" aria-label="A floor plan with a living room, kitchen, two bedrooms and a bathroom">
      <rect className="fp-room fp-a" x="20" y="20" width="130" height="100" />
      <rect className="fp-room fp-b" x="20" y="120" width="130" height="80" />
      <rect className="fp-room fp-c" x="150" y="20" width="150" height="90" />
      <rect className="fp-room fp-d" x="150" y="110" width="70" height="90" />
      <rect className="fp-room fp-e" x="220" y="110" width="80" height="90" />

      {/* Furniture */}
      <g className="fp-furniture">
        <rect x="34" y="34" width="62" height="20" rx="4" />
        <rect x="56" y="70" width="40" height="26" rx="3" />
        <path d="M30 190V140h14v36h56v14z" />
        <rect x="236" y="30" width="48" height="56" rx="3" />
        <rect x="236" y="30" width="48" height="12" rx="3" />
        <rect x="160" y="170" width="22" height="22" rx="10" />
        <rect x="244" y="150" width="40" height="40" rx="3" />
      </g>

      {/* Walls, drawn in on load */}
      <rect className="fp-wall fp-outer" x="20" y="20" width="280" height="180" pathLength={1} />
      <path className="fp-wall fp-inner" pathLength={1} d="M150 20V52M150 76V140M150 164V200M20 120H60M90 120H150M150 110H170M194 110H240M264 110H300M220 110V200" />

      {/* Gaps for the front door and windows */}
      <rect className="fp-gap" x="96" y="196" width="26" height="8" />
      <g className="fp-window">
        <rect x="46" y="17" width="64" height="6" />
        <rect x="297" y="36" width="6" height="56" />
        <rect x="236" y="197" width="44" height="6" />
      </g>
      <g className="fp-door">
        <path d="M150 76H174M150 52A24 24 0 0 1 174 76" />
        <path d="M170 110V134M194 110A24 24 0 0 1 170 134" />
        <path d="M240 110V134M264 110A24 24 0 0 1 240 134" />
        <path d="M96 200V176M122 200A26 26 0 0 0 96 174" />
      </g>

      <g className="fp-label">
        <text x="85" y="66">Living</text>
        <text x="85" y="78" className="fp-area">32 m²</text>
        <text x="110" y="152">Kitchen</text>
        <text x="110" y="164" className="fp-area">26 m²</text>
        <text x="190" y="60">Bedroom</text>
        <text x="190" y="72" className="fp-area">34 m²</text>
        <text x="200" y="146" className="fp-small">Bath</text>
        <text x="263" y="144" className="fp-small">Bedroom 2</text>
      </g>

      <g className="fp-dim">
        <path d="M20 214H300M20 209V219M300 209V219" />
        <text x="160" y="226">14.0 m</text>
      </g>
    </svg>
  );
}

/** A small house, in isometric view. */
export function HouseArt({ className = '' }: { className?: string }) {
  return (
    <svg className={`iso ${className}`} viewBox="55 0 210 160" role="img" aria-label="A 3D model of a house">
      <polygon className="iso-ground" points="150,40 253.9,80 167.3,150 63.4,90" />
      <path className="iso-path" d="M194 112 L232 134" />
      <g className="iso-tree">
        <path d="M78 96V82" />
        <circle cx="78" cy="76" r="10" />
        <path d="M238 112V96" />
        <circle cx="238" cy="88" r="13" />
      </g>
      <polygon className="iso-roof-back" points="150,20 219.3,60 193.3,51 124,11" />
      <polygon className="iso-right" points="219.3,100 167.3,130 167.3,90 219.3,60" />
      <polygon className="iso-left" points="98,90 167.3,130 167.3,90 98,50" />
      <polygon className="iso-gable" points="219.3,60 167.3,90 193.3,51" />
      <polygon className="iso-roof" points="98,50 167.3,90 193.3,51 124,11" />
      <polygon className="iso-glass" points="108.4,78 122.3,86 122.3,72 108.4,64" />
      <polygon className="iso-glass" points="139.6,96 153.5,104 153.5,90 139.6,82" />
      <polygon className="iso-door" points="200.2,111 188.1,118 188.1,90 200.2,83" />
    </svg>
  );
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      {children}
    </svg>
  );
}

const ICONS = {
  chat: <path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" />,
  plan: <path d="M3 3h18v18H3zM3 12h8M11 3v6M11 14v7M15 12h6" />,
  check: <path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5zM8.5 12l2.5 2.5 4.5-5" />,
  pdf: <path d="M6 2h9l5 5v15H6zM14 2v6h6M9 13h7M9 17h5" />,
  cube: <path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10" />,
  walk: <path d="M3 11 12 3l9 8v10H3zM10 13v6l5-3z" />,
  megaphone: <path d="M3 10v4l3 1 2 5h2l-1-4.4L16 18V6L6 9zM19 9a3 3 0 0 1 0 6" />,
  brush: <path d="M18 3 9 12l3 3 9-9zM9 12c-3 0-5 2-5 5 0 1.5-1 2.5-2 3 4 1 9 0 10-5z" />,
  share: <path d="M8 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM22 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM22 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM7.6 10.6l8.8-4.2M7.6 13.4l8.8 4.2" />,
  compass: <path d="M12 5 6 21M12 5l6 16M8.2 15h7.6M12 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z" />,
  home: <path d="M3 11 12 3l9 8M5 9v12h14V9M12 18s-3.5-2.2-3.5-4.4A1.8 1.8 0 0 1 12 12.5a1.8 1.8 0 0 1 3.5 1.1c0 2.2-3.5 4.4-3.5 4.4z" />,
  crane: <path d="M5 21V5h15M5 5l4-3h6l5 3M17 5v5M15 10h4v3h-4zM2 21h8M5 9l4-4M5 13l4-4" />,
};

const STEPS: { icon: ReactNode; title: string; text: string }[] = [
  { icon: ICONS.chat, title: 'Write what you want', text: 'Plot size, rooms, floors and the things that matter to you, in English, Hindi, Marathi or Hinglish. The assistant asks if something important is missing.' },
  { icon: ICONS.check, title: 'Get a checked plan', text: 'A layout engine places every wall, then checks the plan for problems such as blocked exits and cramped rooms before you see it.' },
  { icon: ICONS.share, title: 'Use it everywhere', text: 'The same design becomes drawings, a 3D model, a walkthrough and marketing material. Change it once, and everything follows.' },
];

const OUTPUTS: { icon: ReactNode; title: string; text: string }[] = [
  { icon: ICONS.plan, title: 'Floor plans', text: 'Measured plans with room areas, as a drawing or a DXF for your CAD software.' },
  { icon: ICONS.pdf, title: 'Drawing set', text: 'A PDF set with plans, schedules and a rough cost estimate.' },
  { icon: ICONS.cube, title: '3D model', text: 'See the building in 3D, and download it as a GLB file.' },
  { icon: ICONS.walk, title: 'Walkthrough', text: 'Walk through the rooms in the browser, open doors and try finishes.' },
  { icon: ICONS.brush, title: 'Edit and decorate', text: 'Move walls, paint them, and place over 100 pieces of furniture or your own models.' },
  { icon: ICONS.megaphone, title: 'Marketing', text: 'Brochures and videos, with AI pictures or your own photos.' },
];

const AUDIENCES: { icon: ReactNode; title: string; lead: string; points: string[] }[] = [
  { icon: ICONS.compass, title: 'Architects', lead: 'Get from a client brief to a first option in minutes.', points: ['Compare options before you draw', 'Export DXF to keep working in CAD', 'Share a link the client can walk through'] },
  { icon: ICONS.home, title: 'Homeowners', lead: 'See your future home before you spend on it.', points: ['Describe it in your own words', 'Walk through it and try colours', 'Take a clear plan to your architect'] },
  { icon: ICONS.crane, title: 'Builders', lead: 'Sell homes before they are built.', points: ['Brochures and videos from the plan', 'A walkthrough buyers can open on a phone', 'Rough costs for early decisions'] },
];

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
            <div className="lp-hero-copy">
              <p className="lp-eyebrow">AI design assistant for buildings</p>
              <h1>
                Write what you want to build. <span>Get the plan, the 3D tour and the brochure.</span>
              </h1>
              <p className="lp-lede">Describe a home or an office in plain words. The assistant draws a checked floor plan, then turns that one design into drawings, a 3D model, a walkthrough and marketing material.</p>
              <div className="lp-cta">
                <button className="button primary lp-big" onClick={start}>
                  Get started
                </button>
                <a className="button lp-big" href="#how">
                  See how it works
                </a>
              </div>
              <ul className="lp-formats" aria-label="What you get">
                {['Floor plan', 'DXF', 'Drawing set', '3D model', 'Walkthrough', 'Brochure', 'Video'].map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>

            <div className="lp-art">
              <div className="art-window">
                <div className="art-bar">
                  <i />
                  <i />
                  <i />
                  <span>New project</span>
                </div>
                <div className="art-body">
                  <div className="art-chat">
                    <p className="bubble me">A 2-bedroom home of about 125 m², with an open kitchen and a big living room.</p>
                    <p className="bubble ai">
                      Here is your plan: 2 bedrooms and a bathroom, <strong>126 m²</strong> on one floor.
                    </p>
                    <div className="art-steps">
                      <span>✓ Read your brief</span>
                      <span>✓ Drew the plan</span>
                      <span>✓ Checked it</span>
                    </div>
                  </div>
                  <div className="art-plan">
                    <FloorPlanArt />
                  </div>
                </div>
              </div>
              <div className="art-float art-house">
                <HouseArt />
                <span>3D model</span>
              </div>
              <div className="art-float art-chip">
                <Icon>{ICONS.check}</Icon> No problems found
              </div>
              <div className="art-float art-brochure">
                <div className="brochure-pic">
                  <HouseArt className="small" />
                </div>
                <strong>Garden Court</strong>
                <span>2 bedroom homes</span>
                <i />
                <i className="short" />
              </div>
            </div>
          </div>
        </section>

        <section id="how" className="lp-section">
          <div className="lp-wrap">
            <p className="lp-eyebrow">How it works</p>
            <h2>From a few sentences to a design you can share</h2>
            <ol className="lp-steps">
              {STEPS.map((step, i) => (
                <li key={step.title}>
                  <div className="step-head">
                    <span className="step-no">{i + 1}</span>
                    <Icon>{step.icon}</Icon>
                  </div>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="features" className="lp-section lp-tinted">
          <div className="lp-wrap lp-features">
            <div className="lp-features-intro">
              <p className="lp-eyebrow">What you get</p>
              <h2>One design. Everything you need from it.</h2>
              <p className="lp-lede">Every output comes from the same building model, so the plan, the 3D view and the brochure always agree.</p>
              <div className="lp-one-source" aria-hidden="true">
                <div className="source-core">
                  <Icon>{ICONS.plan}</Icon>
                  <span>Your design</span>
                </div>
                {[ICONS.pdf, ICONS.cube, ICONS.walk, ICONS.megaphone].map((icon, i) => (
                  <div key={i} className={`source-out o${i}`}>
                    <Icon>{icon}</Icon>
                  </div>
                ))}
                <svg className="source-lines" viewBox="0 0 300 200" preserveAspectRatio="none">
                  <path d="M150 100 L40 34M150 100 L260 34M150 100 L40 166M150 100 L260 166" />
                </svg>
              </div>
            </div>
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
                  <div className="aud-icon">
                    <Icon>{audience.icon}</Icon>
                  </div>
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
                <p>Describe the building you have in mind, and see a plan in a few minutes.</p>
              </div>
              <button className="button lp-big lp-invert" onClick={start}>
                Get started
              </button>
              <HouseArt className="final-house" />
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-row">
          {brand}
          <p>Plans, costs and pictures are early drafts. A licensed professional must review a design before anything is built.</p>
          <ThemeSwitch />
        </div>
      </footer>
    </div>
  );
}
