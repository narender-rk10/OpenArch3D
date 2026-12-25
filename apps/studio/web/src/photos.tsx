/**
 * F-224: the Photo-real step. Pictures of the outside and each room, and a walkthrough film through every
 * room, made in Blender on this computer; the AI dresses the rooms and checks its own pictures. The weather
 * and hour are the project's mood, set from the chat.
 */
import { useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.js';
import { AskCard, type Idea } from './ask-card.js';
import { PHOTOS_KEY } from './making.js';
import { RoomTour, type TourSpot } from './pano.js';
import './photos.css';

interface Photo {
  id: string;
  label: string;
  url: string;
}
interface Saved {
  blender: boolean;
  photos: (Photo & { createdAt: string })[];
  filmUrl?: string;
  filmAt?: string;
  tour?: { at: string; quality: 'preview' | 'final'; spots: TourSpot[] };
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
  { label: 'Pictures', words: 'Make photo-real pictures of the outside and each room.' },
  { label: '360° tour', words: 'Make a photo-real 360° tour of the rooms.' },
  { label: 'Walkthrough film', words: 'Make a photo-real walkthrough film in Blender.' },
];

export function PhotosTab({ project, version }: { project: Project; version: number }) {
  const [blender, setBlender] = useState<boolean | null>(null);
  // What this project already has, kept by the server: the latest pictures and the latest film.
  const [saved, setSaved] = useState<Saved | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const live = useRef(true);

  const load = () =>
    api<Saved>(`/projects/${project.id}/photos`)
      .then((found) => {
        if (!live.current) return;
        setBlender(found.blender);
        setSaved(found);
      })
      .catch(() => live.current && setBlender(false));

  // Follow a job until it ends, then show what the project now has.
  const follow = async (jobId: string) => {
    const forget = () => {
      if (localStorage.getItem(PHOTOS_KEY(project.id)) === jobId) localStorage.removeItem(PHOTOS_KEY(project.id));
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
    const kept = localStorage.getItem(PHOTOS_KEY(project.id));
    if (kept && kept !== following.current) {
      following.current = kept;
      void follow(kept);
    }
  }, [project.id, version]);

  const running = job?.status === 'queued' || job?.status === 'running';
  const made = job?.status === 'succeeded' ? job.result : undefined;
  const percent = Math.round((job?.progress ?? 0) * 100);
  const photos = saved?.photos ?? [];
  // Only what there is none of yet: what is made speaks for itself.
  const ideas = IDEAS.filter((_, i) => [photos.length === 0, !saved?.tour, !saved?.filmUrl][i]);

  return (
    <div className="photos">
      <header className="photos-head">
        <h2>Photo-real</h2>
        <p className="muted">
          Realistic pictures of the outside and each room, a 360° tour you look round and walk through yourself, and a walkthrough film, made in Blender on this computer. The AI dresses the rooms with lived-in
          things and light, looks at the pictures, and corrects them.
        </p>
      </header>

      {blender === false ? (
        <section className="card photos-empty">
          <h3>Blender is not set up</h3>
          <p className="muted">
            Install Blender (free, from blender.org), set <code>OPENARCH3D_BLENDER_PATH</code> in <code>.env</code> to its <code>blender.exe</code>, and restart the studio.
          </p>
        </section>
      ) : (
        blender &&
        !running &&
        ideas.length > 0 && (
          <AskCard title={ideas.length === IDEAS.length ? 'Nothing made yet' : 'Not made yet'} ideas={ideas}>
            Pictures take a few minutes, a 360° tour about 10, a film about 15. Say “best quality” for sharper ones, which take several times longer, and “at night” or “in the rain” for another light.
          </AskCard>
        )
      )}

      {running && (
        <section className="card photos-running" role="status" aria-live="polite">
          <div className="photos-bar" aria-hidden="true">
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

      {saved?.tour && saved.tour.spots.length > 0 && <RoomTour key={saved.tour.at} spots={saved.tour.spots} made={when(saved.tour.at)} />}

      {saved?.filmUrl && (
        <section className="card photos-film">
          <h3>Walkthrough film</h3>
          <p className="muted small">Made {when(saved.filmAt)}. In at the front door, then every room on the ground floor.</p>
          <video src={saved.filmUrl} controls preload="metadata" playsInline aria-label="Walkthrough film, made in Blender" />
          <a className="button quiet" href={saved.filmUrl} download="walkthrough.mp4">
            Download film
          </a>
        </section>
      )}

      {photos.length > 0 && (
        <>
          <p className="muted small">Pictures made {when(photos[0]!.createdAt)}. Artist’s impressions: furniture and finishes are suggestions.</p>
          <div className="photos-grid">
            {photos.map((p) => (
              <figure key={p.id} className="card photos-shot">
                <a href={p.url} target="_blank" rel="noreferrer" title={`Open ${p.label} full size`}>
                  <img src={p.url} alt={`${p.label}, photo-real picture`} loading="lazy" />
                </a>
                <figcaption>
                  <span>{p.label}</span>
                  <a href={p.url} download={`${p.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`}>
                    Download
                  </a>
                </figcaption>
              </figure>
            ))}
          </div>
        </>
      )}

      {made && made.log.length > 0 && (
        <section className="card photos-log">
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
