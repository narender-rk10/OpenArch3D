/**
 * F-277, F-279: films of the design, made in its own walkthrough from what the person asks: a tour, or an advert of
 * short shots, with titles and music. Every film made is kept here.
 */
import { useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.js';
import { AskCard, type Idea } from './ask-card.js';
import './film.css';

/** Where this page finds the job it is to follow. The browser keeps it, so a page opened later still finds it. */
const FILM_KEY = (projectId: string) => `film:${projectId}`;
export function followFilm(projectId: string, jobId: string): void {
  try {
    localStorage.setItem(FILM_KEY(projectId), jobId);
  } catch {
    /* private window: the film still shows when the page is opened again */
  }
}

interface Saved {
  ready: boolean;
  films: { id: string; title: string; url: string; at: string }[];
}
interface Made {
  plan?: { kind: 'tour' | 'advert'; title: string; mood: string };
  log: { step: string; by: 'ai' | 'default'; note?: string }[];
}
interface Job {
  jobId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress?: number;
  result?: Made;
  error?: { message: string };
}
const MOOD_WORD: Record<string, string> = { sunny: 'a sunny morning', summer: 'a summer noon', cloudy: 'a cloudy day', rainy: 'a rainy day', winter: 'a winter day', evening: 'the evening', night: 'night' };
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '');

const IDEAS: Idea[] = [
  { label: 'A calm tour', words: 'Make a film: a calm tour through all of it, with soft music.' },
  { label: 'An advert', words: 'Make a 30 second advert film that shows the best places, with a title and music.' },
  { label: 'A tall advert for Reels', words: 'Make a 20 second tall advert film for Reels, bright and quick.' },
];

export function FilmTab({ project, version }: { project: Project; version: number }) {
  const [ready, setReady] = useState<boolean | null>(null);
  // The latest film, kept by the server.
  const [saved, setSaved] = useState<Saved | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const live = useRef(true);

  const load = () =>
    api<Saved>(`/projects/${project.id}/film`)
      .then((found) => {
        if (!live.current) return;
        setReady(found.ready);
        setSaved(found);
      })
      .catch(() => live.current && setReady(false));

  // Follow a job until it ends, then show what the project now has.
  const follow = async (jobId: string) => {
    const forget = () => {
      if (localStorage.getItem(FILM_KEY(project.id)) === jobId) localStorage.removeItem(FILM_KEY(project.id));
    };
    for (let i = 0; live.current && i < 4000; i++) {
      let found: Job;
      try {
        ({ job: found } = await api<{ job: Job }>(`/jobs/${jobId}`));
      } catch {
        forget();
        setJob(null);
        return;
      }
      // A newer job has taken over, or the page is gone.
      if (!live.current || following.current !== jobId) return;
      setJob(found);
      if (found.status === 'succeeded' || found.status === 'failed' || found.status === 'cancelled') {
        forget();
        if (found.status === 'succeeded') await load();
        return;
      }
      await new Promise((done) => setTimeout(done, 3000));
    }
  };

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // F-233: the assistant starts the job and leaves its id here; a new version says to look again.
  const following = useRef('');
  useEffect(() => {
    void load();
    const kept = localStorage.getItem(FILM_KEY(project.id));
    if (kept && kept !== following.current) {
      following.current = kept;
      void follow(kept);
    }
  }, [project.id, version]);

  const running = job?.status === 'queued' || job?.status === 'running';
  const films = saved?.films ?? [];
  const made = job?.status === 'succeeded' ? job.result : undefined;
  const percent = Math.round((job?.progress ?? 0) * 100);

  return (
    <div className="film">
      <header className="film-head">
        <h2>Walkthrough film</h2>
        <p className="muted">
          Tell the assistant what you want: a tour or an advert, how long, the mood, the light and the words. The AI plans the shots, and your own 3D walkthrough is filmed, with titles and music.
        </p>
      </header>

      {ready === false ? (
        <section className="card film-empty">
          <h3>Google Chrome was not found</h3>
          <p className="muted">
            Films are made with it, in the background. Install Google Chrome on the computer the studio runs on, and restart the studio.
          </p>
        </section>
      ) : (
        ready &&
        !running && (
          <AskCard title={films.length ? 'Make another' : 'No film yet'} ideas={IDEAS}>
            One film at a time. A longer film takes longer, and a computer without a graphics card is much slower. There is no spoken voice yet.
          </AskCard>
        )
      )}

      {running && (
        <section className="card film-running" role="status" aria-live="polite">
          <div className="film-bar" aria-hidden="true">
            <span style={{ width: `${percent}%` }} />
          </div>
          <p>
            {percent < 8 ? 'Planning the shots' : 'Filming your walkthrough'}… {percent}%. You can leave this step; it carries on.
          </p>
        </section>
      )}

      {job?.status === 'failed' && (
        <p className="notice bad" role="alert">
          It could not be made: {job.error?.message ?? 'the recording stopped.'}
        </p>
      )}

      {films.map((film) => (
        <section key={film.id} className="card film-made">
          <h3>{film.title}</h3>
          <p className="muted small">Saved {when(film.at)}. An artist’s impression: furniture and finishes are suggestions.</p>
          <video src={film.url} controls preload="metadata" playsInline aria-label={film.title} />
          <a className="button quiet" href={film.url} download="film.mp4">
            Download film
          </a>
        </section>
      ))}

      {made && made.log.length > 0 && (
        <section className="card film-log">
          <h3>What was done</h3>
          <p className="muted small">
            {made.plan?.kind === 'advert' ? 'An advert' : 'A tour'}, in {MOOD_WORD[made.plan?.mood ?? ''] ?? 'daylight'}.
          </p>
          <ol>
            {made.log.map((l, i) => (
              <li key={i}>
                <strong>{l.step}</strong> {l.by === 'ai' ? '(the AI)' : '(built-in)'}
                {l.note ? `: ${l.note}` : ''}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
