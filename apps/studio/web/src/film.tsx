/**
 * F-224, F-268: the walkthrough film through every room, made in Blender on this computer; the AI dresses the
 * rooms and checks its own work. The weather and hour are the project's mood, set from the chat.
 */
import { useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.js';
import { AskCard, type Idea } from './ask-card.js';
import { FILM_KEY } from './making.js';
import './film.css';

interface Saved {
  blender: boolean;
  filmUrl?: string;
  filmAt?: string;
}
interface Made {
  device: string;
  quality: 'preview' | 'final';
  mood: string;
  log: { step: string; by: 'ai' | 'default'; problems?: string[]; note?: string }[];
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
  { label: 'Quick film', words: 'Make a realistic walkthrough film.' },
  { label: 'Best quality', words: 'Make a realistic walkthrough film in the best quality.' },
  { label: 'At night', words: 'Set it to night, then make a realistic walkthrough film.' },
];

export function FilmTab({ project, version }: { project: Project; version: number }) {
  const [blender, setBlender] = useState<boolean | null>(null);
  // The latest film, kept by the server.
  const [saved, setSaved] = useState<Saved | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const live = useRef(true);

  const load = () =>
    api<Saved>(`/projects/${project.id}/film`)
      .then((found) => {
        if (!live.current) return;
        setBlender(found.blender);
        setSaved(found);
      })
      .catch(() => live.current && setBlender(false));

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
  const made = job?.status === 'succeeded' ? job.result : undefined;
  const percent = Math.round((job?.progress ?? 0) * 100);

  return (
    <div className="film">
      <header className="film-head">
        <h2>Walkthrough film</h2>
        <p className="muted">
          A realistic film in at the front door and through every room on the ground floor, made in Blender on this computer. The AI dresses the rooms with lived-in things and light, looks at its own work, and corrects it.
        </p>
      </header>

      {blender === false ? (
        <section className="card film-empty">
          <h3>Blender is not set up</h3>
          <p className="muted">
            Install Blender (free, from blender.org), set <code>OPENARCH3D_BLENDER_PATH</code> in <code>.env</code> to its <code>blender.exe</code>, and restart the studio.
          </p>
        </section>
      ) : (
        blender &&
        !running &&
        !saved?.filmUrl && (
          <AskCard title="No film yet" ideas={IDEAS}>
            A film takes about 15 minutes. The best quality takes several times longer. Say “at night” or “in the rain” for another light.
          </AskCard>
        )
      )}

      {running && (
        <section className="card film-running" role="status" aria-live="polite">
          <div className="film-bar" aria-hidden="true">
            <span style={{ width: `${percent}%` }} />
          </div>
          <p>
            Rendering in Blender… {percent}%. You can leave this step; it carries on.
          </p>
        </section>
      )}

      {job?.status === 'failed' && (
        <p className="notice bad" role="alert">
          It could not be made: {job.error?.message ?? 'Blender stopped.'}
        </p>
      )}

      {saved?.filmUrl && (
        <section className="card film-made">
          <p className="muted small">Made {when(saved.filmAt)}. An artist’s impression: furniture and finishes are suggestions.</p>
          <video src={saved.filmUrl} controls preload="metadata" playsInline aria-label="Walkthrough film, made in Blender" />
          <a className="button quiet" href={saved.filmUrl} download="walkthrough.mp4">
            Download film
          </a>
        </section>
      )}

      {made && made.log.length > 0 && (
        <section className="card film-log">
          <h3>What was done</h3>
          <p className="muted small">
            {made.quality === 'final' ? 'Best quality' : 'Quick'}, on {MOOD_WORD[made.mood] ?? made.mood}, rendered on {made.device || 'this computer'}.
          </p>
          <ol>
            {made.log.map((l, i) => (
              <li key={i}>
                <strong>{l.step}</strong> {l.by === 'ai' ? '(the AI)' : '(built-in)'}
                {l.note ? `: ${l.note}` : ''}
                {l.problems && l.problems.length > 0 && <span className="muted"> Found and fixed: {l.problems.join('; ')}.</span>}
                {l.problems && l.problems.length === 0 && <span className="muted"> Nothing to fix.</span>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
