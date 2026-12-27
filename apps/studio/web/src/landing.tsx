/**
 * F-273: the public homepage. Dark unless light is chosen, a plain face beside a serif, and motion that shows how a
 * design comes about. Every model and picture is the studio's own (scripts/landing-media.ts), and every claim is built.
 */
import { useState, type ReactNode } from 'react';
import { Model, SCALES } from './landing-art.js';
import { HeroBuild } from './landing-hero.js';
import linesPicture from './landing-media/lines.jpg';
import modelPicture from './landing-media/model.jpg';
import planPicture from './landing-media/plan.jpg';
import servicesPicture from './landing-media/services.jpg';
import streetPicture from './landing-media/street.jpg';
import walkPicture from './landing-media/walk-living.jpg';
import xrayPicture from './landing-media/xray.jpg';
import { useMotion, useReveal } from './landing-motion.js';
import { applyTheme, readTheme } from './theme.js';
import './landing.css';

type Go = (to: string) => void;

/** Line drawings of the four ways to begin, drawn as they are reached. */
const STARTS: { tag: string; title: string; text: string; art: ReactNode }[] = [
  {
    tag: 'In your words', title: 'Describe it', text: 'Write what you want, from one room to a township. The assistant asks if something important is missing.',
    art: (<><path d="M20 24h96v44H52L36 82V68H20z" /><path className="thin" d="M34 40h66M34 52h42" /><path d="M96 104l34-18 34 18v34l-34 18-34-18z" /><path className="thin" d="M96 104l34 18 34-18M130 122v34" /></>),
  },
  {
    tag: 'Photos, sketches, plans', title: 'Show it', text: 'Add pictures of what you like, a sketch on paper or a floor plan, and the design starts from them.',
    art: (<><path d="M28 34h74v58H28z" /><path className="thin" d="M28 80l22-22 18 16 12-10 22 20M82 50a6 6 0 1 0 .1 0" /><path d="M88 76h74v66H88z" /><path className="thin" d="M88 106h34M122 76v44M122 132v10M122 106h14M150 106h12" /></>),
  },
  {
    tag: 'By hand', title: 'Draw it', text: 'Draw and move walls, add doors and windows, and place furniture. Rooms close themselves and every change is checked.',
    art: (<><path d="M30 118l66-38 66 38-66 38z" /><path d="M30 118V74l66-38v44M96 36l66 38v44" /><path className="thin" d="M63 99V55M129 99V55M96 80l33 19" /><circle cx="30" cy="74" r="3" /><circle cx="96" cy="36" r="3" /><circle cx="162" cy="74" r="3" /></>),
  },
  {
    tag: 'Bigger', title: 'Lay out a township', text: 'Plots, roads, parks, a school, a train or a merry-go-round, with buildings you can go into.',
    art: (<><path d="M20 112l76-42 76 42-76 42z" /><path className="thin" d="M58 91l76 42M134 91l-76 42" /><path d="M52 104V78l18-10 18 10v20M104 96V52l18-10 18 10v46" /><path className="thin" d="M70 88v26M122 62v36M104 52l18 10 18-10M52 78l18 10 18-10" /></>),
  },
];

/** What a design is made of, from the outside in. */
const TREE: { name: string; depth: number; text: string; can: string }[] = [
  { name: 'Township', depth: 0, text: 'The land, its plots, roads, parks and rides. A single home can do without one.', can: 'Draw plots and roads, add outdoor items' },
  { name: 'Building', depth: 1, text: 'A house, a flat, an office or a tower standing on its plot.', can: 'Compare layouts, go back to an earlier version' },
  { name: 'Floor', depth: 2, text: 'One storey with its height, joined to the next by stairs you can walk up.', can: 'Look at one floor or all of them' },
  { name: 'Room', depth: 3, text: 'A space with a name and a use, whose area follows its walls.', can: 'Rename it, change its use, paint it' },
  { name: 'Wall', depth: 4, text: 'A real wall with a thickness and a height, joined to its neighbours at the corners.', can: 'Move it, paint each side, cover it with brick or tile' },
  { name: 'Door and window', depth: 5, text: 'Cut into its wall, and carried along when the wall moves.', can: 'Slide it, resize it, paint its frame' },
  { name: 'Furniture', depth: 4, text: 'Over 100 pieces at their true size, and your own GLB models.', can: 'Drag, turn, resize, copy' },
  { name: 'Pipe and cable', depth: 4, text: 'Water, drains, power and AC, routed along the walls and sized by rules.', can: 'Drag a run, see it flow, walk among them' },
];

const VIEWS: { picture: string; title: string; text: string }[] = [
  { picture: modelPicture, title: '3D', text: 'The whole model. Turn it, and change it where you see it.' },
  { picture: planPicture, title: 'Plan', text: 'Rooms, areas and furniture, ready to print as a PDF set.' },
  { picture: linesPicture, title: 'Lines', text: 'The same model as a clean drawing.' },
  { picture: xrayPicture, title: 'See-through', text: 'Walls turn to glass and what is inside stays.' },
  { picture: walkPicture, title: 'Walk', text: 'At eye height, through the doors and up the stairs.' },
  { picture: streetPicture, title: 'Street', text: 'Go outside and walk a township, with its traffic and people.' },
];

const SERVICES: { name: string; text: string }[] = [
  { name: 'Electrical', text: 'circuits, switches and the board' },
  { name: 'Plumbing', text: 'cold and hot water, waste and vents' },
  { name: 'Air conditioning', text: 'units, pipes and condensate' },
  { name: 'Fire', text: 'detectors, sprinklers and exits' },
  { name: 'Lighting', text: 'fittings and light levels' },
  { name: 'Solar', text: 'panels on the roof and their yield' },
  { name: 'Data and CCTV', text: 'network points and cameras' },
  { name: 'Cost', text: 'quantities and a rough estimate' },
];

const PEOPLE = ['Homeowners', 'Architects', 'Interior designers', 'Builders', 'Property developers', 'Estate agents', 'Electricians', 'Plumbers', 'Town planners', 'Students'];

const QUESTIONS: { ask: string; answer: string }[] = [
  { ask: 'Do I need to know CAD?', answer: 'No. You write in your own words, in English, Hindi, Marathi or Hinglish, and click or drag to change things. If you do use CAD, take the design with you as DWG, DXF or IFC.' },
  { ask: 'Which files can I take away?', answer: 'DWG and DXF drawings, IFC for BIM, GLB for 3D and a PDF drawing set. City networks also come as files for EPANET, SWMM and pandapower.' },
  { ask: 'Can other people see my design?', answer: 'Only if you make a link. Whoever has it can walk through the design in the browser without an account, and you can withdraw it at any time.' },
  { ask: 'Which AI does it use?', answer: 'The one you connect. You enter your provider’s key in Settings and choose from the models it offers. Editing, painting and walking through a design need no AI.' },
  { ask: 'Can I build from it?', answer: 'Not by itself. Plans, costs and engineering are early drafts. A licensed professional must check a design before anything is built.' },
];

const Arrow = () => (
  <svg className="lp-arrow" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M7 17 17 7M9 7h8v8" />
  </svg>
);

/** The numbered line over a heading. */
const Eyebrow = ({ no, children }: { no?: number; children: ReactNode }) => (
  <p className="lp-eyebrow">
    {no !== undefined && <span aria-hidden="true">00{no} / </span>}
    {children}
  </p>
);

/** Pick a scale and see an example brief and what it becomes. */
function ScaleShowcase() {
  const [chosen, setChosen] = useState(4);
  const scale = SCALES[chosen]!;
  return (
    <div className="showcase rv">
      <div className="showcase-scales" role="group" aria-label="Examples by size">
        {SCALES.map((s, i) => (
          <button key={s.id} type="button" aria-pressed={i === chosen} onClick={() => setChosen(i)}>
            {s.label}
          </button>
        ))}
      </div>
      <Model id={scale.id} />
      <div className="showcase-words">
        <p className="showcase-brief" aria-live="polite">
          <span>You write</span>
          {scale.brief}
        </p>
        <ul className="showcase-gets" aria-label="What you get">
          {scale.gets.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ModelTree() {
  const [chosen, setChosen] = useState(4);
  const part = TREE[chosen]!;
  return (
    <div className="lp-tree rv">
      <ul aria-label="What a design is made of">
        {TREE.map((t, i) => (
          <li key={t.name}>
            <button type="button" aria-pressed={i === chosen} style={{ paddingLeft: 14 + t.depth * 13 }} onClick={() => setChosen(i)} onPointerEnter={(e) => e.pointerType === 'mouse' && setChosen(i)}>
              <i aria-hidden="true" />
              {t.name}
            </button>
          </li>
        ))}
      </ul>
      <div className="lp-node" key={part.name} aria-live="polite">
        <h3>{part.name}</h3>
        <p>{part.text}</p>
        <p className="lp-can">
          <span>You can</span>
          {part.can}
        </p>
      </div>
    </div>
  );
}

function LightSwitch() {
  const [light, setLight] = useState(() => readTheme() === 'light');
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!light}
      aria-label="Dark theme"
      className="lp-light"
      onClick={() => {
        applyTheme(light ? 'dark' : 'light');
        setLight(!light);
      }}
    >
      <span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={light ? 'M12 8a4 4 0 1 0 .1 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500 19 19M5 19l1.500-1.500M17.500 6.500 19 5' : 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500Z'} />
        </svg>
      </span>
    </button>
  );
}

export function Landing({ go, brand }: { go: Go; brand: ReactNode }) {
  const start = () => go('/signup');
  const [playing, toggle] = useMotion();
  useReveal();
  const begin = (label: string) => (
    <button type="button" className="lp-pill solid" onClick={start}>
      {label}
      <Arrow />
    </button>
  );
  return (
    <div className={`landing${playing ? '' : ' still'}`}>
      <header className="lp-nav">
        <div className="lp-nav-row">
          {brand}
          <nav className="lp-links" aria-label="Sections">
            <a href="#start">Start</a>
            <a href="#model">Edit</a>
            <a href="#services">Services</a>
            <a href="#views">Views</a>
            <a href="#who">Who it is for</a>
          </nav>
          <span className="spacer" />
          <LightSwitch />
          <button type="button" className="lp-pill lp-signin" onClick={() => go('/login')}>
            Sign in
          </button>
          <button type="button" className="lp-pill solid" onClick={start}>
            Get started
          </button>
        </div>
      </header>

      <main>
        <section className="lp-hero">
          <div className="lp-wrap lp-hero-words">
            <div>
              <p className="lp-eyebrow lp-up">
                <i className="lp-dot" aria-hidden="true" />
                From one room to a whole township
              </p>
              <h1 className="lp-up">
                Describe it. Change it. <em>Walk through it.</em>
              </h1>
            </div>
            <div className="lp-up late">
              <p className="lp-lede">Write what you want to build. You get a checked plan and a 3D model you can edit by hand, paint, furnish and walk through before it exists.</p>
              <div className="lp-cta">
                {begin('Start a design')}
                <a className="lp-pill" href="#start">
                  See how it works
                </a>
              </div>
            </div>
          </div>
          <div className="lp-stagewrap lp-up later">
            <HeroBuild />
          </div>
        </section>

        <section id="start" className="lp-section">
          <div className="lp-wrap">
            <div className="lp-head rv">
              <Eyebrow no={1}>Four ways in</Eyebrow>
              <h2>
                Start from <em>whatever you have.</em>
              </h2>
              <p className="lp-lede">A sentence, a photo, a sketch or a blank page. Each one ends in the same model, which you can keep changing.</p>
            </div>
            <ul className="lp-starts">
              {STARTS.map((s) => (
                <li key={s.title} className="rv">
                  <svg viewBox="0 0 192 172" aria-hidden="true">
                    {s.art}
                  </svg>
                  <p className="lp-tag">{s.tag}</p>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="model" className="lp-section">
          <div className="lp-wrap lp-split">
            <div className="lp-head rv">
              <Eyebrow no={2}>One model</Eyebrow>
              <h2>
                Always a building, <em>never just a picture.</em>
              </h2>
              <p className="lp-lede">A wall is a wall, with two sides you can paint and a door that moves with it. Change it by hand or ask the assistant. The plan, the 3D view and the drawings all follow.</p>
            </div>
            <ModelTree />
          </div>
        </section>

        <section id="scale" className="lp-section">
          <div className="lp-wrap">
            <div className="lp-head rv">
              <Eyebrow no={3}>Any size</Eyebrow>
              <h2>
                One room today. <em>A township tomorrow.</em>
              </h2>
            </div>
            <ScaleShowcase />
          </div>
        </section>

        <section id="services" className="lp-section">
          <div className="lp-wrap">
            <div className="lp-head rv">
              <Eyebrow no={4}>Services and reports</Eyebrow>
              <h2>
                See inside the walls, <em>while it all flows.</em>
              </h2>
              <p className="lp-lede">Pipes and cables are routed and sized by Indian, US or European rules, then drawn in 3D with their water and power moving. Walk among them, or drag one to a better place.</p>
            </div>
            <div className="lp-services rv">
              <img src={servicesPicture} alt="A two-storey house with see-through walls, showing its wiring, water pipes, tank and air conditioning" loading="lazy" width={1000} height={750} />
              <dl>
                {SERVICES.map((s) => (
                  <div key={s.name}>
                    <dt>{s.name}</dt>
                    <dd>{s.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section id="views" className="lp-section">
          <div className="lp-wrap">
            <div className="lp-head rv">
              <Eyebrow no={5}>See it, share it</Eyebrow>
              <h2>
                Every view. <em>One design.</em>
              </h2>
              <p className="lp-lede">Send a link and anyone can walk through it, with no account.</p>
            </div>
            <ul className="lp-views">
              {VIEWS.map((v, i) => (
                <li key={v.title} className="rv">
                  <div>
                    <img src={v.picture} alt="" loading="lazy" width={800} height={600} />
                  </div>
                  <p className="lp-tag" aria-hidden="true">0{i + 1}</p>
                  <h3>{v.title}</h3>
                  <p>{v.text}</p>
                </li>
              ))}
            </ul>
            <div className="lp-formats rv">
              <div>
                <p className="lp-tag">Take away</p>
                <ul>{['DWG', 'DXF', 'IFC', 'GLB', 'PDF drawings', 'EPANET', 'SWMM', 'pandapower'].map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
              <div>
                <p className="lp-tag">Bring in</p>
                <ul>{['Photos', 'Sketches', 'Floor plan pictures', 'GLB furniture'].map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
              <div>
                <p className="lp-tag">Show and sell</p>
                <ul>{['Walkthrough link', 'Tour film', 'Advert film', 'Photos of a view'].map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
            </div>
          </div>
        </section>

        <section id="who" className="lp-section">
          <div className="lp-wrap">
            <div className="lp-head rv">
              <Eyebrow no={6}>Who it is for</Eyebrow>
              <h2>
                For people who plan, <em>own and build.</em>
              </h2>
            </div>
          </div>
          <div className="lp-slide">
            {[0, 1].map((copy) => (
              <ul key={copy} aria-hidden={copy === 1}>
                {PEOPLE.map((who) => (
                  <li key={who}>{who}</li>
                ))}
              </ul>
            ))}
          </div>
          <div className="lp-wrap">
            <button type="button" className="lp-pill lp-hold" onClick={toggle}>
              {playing ? 'Pause movement' : 'Play movement'}
            </button>
          </div>
        </section>

        <section id="questions" className="lp-section">
          <div className="lp-wrap lp-split">
            <div className="lp-head rv">
              <Eyebrow no={7}>Questions</Eyebrow>
              <h2>
                What people <em>ask first.</em>
              </h2>
            </div>
            <div className="lp-faq rv">
              {QUESTIONS.map((q, i) => (
                <details key={q.ask} name="faq" open={i === 0}>
                  <summary>{q.ask}</summary>
                  <p>{q.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-section lp-last">
          <div className="lp-wrap rv">
            <h2>
              Start with <em>a sentence.</em>
            </h2>
            <p className="lp-lede">Describe what you have in mind, and see it take shape.</p>
            <div className="lp-cta">
              {begin('Start a design')}
              <button type="button" className="lp-pill" onClick={() => go('/login')}>
                Sign in
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-row">
          {brand}
          <p>Plans, costs, engineering and pictures are early drafts. A licensed professional must check a design before anything is built.</p>
        </div>
      </footer>
    </div>
  );
}
