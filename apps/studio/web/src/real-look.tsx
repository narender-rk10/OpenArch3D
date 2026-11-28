import { useState } from 'react';
import { api, type Project } from './api.js';

/**
 * F-180: a realistic picture of the 3D view as it is on screen, made by the image model: the design
 * stays as it is, with real materials and daylight. It is kept with the project's pictures.
 */
export function RealLookButton({ project, outside, label }: { project: Project; outside: boolean; label: string }) {
  const [state, setState] = useState<{ busy?: boolean; dataUrl?: string; error?: string } | null>(null);

  const make = async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('.viewer canvas');
    if (!canvas) return;
    // No wider than an image model takes.
    const scale = Math.min(1, 1600 / canvas.width);
    const shot = document.createElement('canvas');
    shot.width = Math.round(canvas.width * scale);
    shot.height = Math.round(canvas.height * scale);
    shot.getContext('2d')!.drawImage(canvas, 0, 0, shot.width, shot.height);
    setState({ busy: true });
    try {
      const result = await api<{ dataUrl: string }>(`/projects/${project.id}/real-look`, { image: shot.toDataURL('image/jpeg', 0.9), label, outside });
      setState({ dataUrl: result.dataUrl });
    } catch (error) {
      const failure = error as Error & { hint?: string };
      setState({ error: `${failure.message}${failure.hint ? ` ${failure.hint}` : ''}` });
    }
  };

  return (
    <>
      <button className="viewer-button" disabled={state?.busy} onClick={() => void make()} title="A realistic picture of this view, made by AI: real materials and daylight. Takes up to a minute.">
        {state?.busy ? 'Making it real…' : 'Real look'}
      </button>
      {state && !state.busy && (
        <div className="real-look" role="dialog" aria-label="Realistic picture">
          {state.dataUrl ? (
            <>
              <img src={state.dataUrl} alt="Realistic picture of this view" />
              <p className="small">Made by AI from this view: materials and light may differ a little from the design. Kept with your pictures, in the Marketing tab.</p>
              <a className="button primary" href={state.dataUrl} download="realistic-view.jpg">
                Download
              </a>
            </>
          ) : (
            <p className="small" role="alert">
              The realistic picture could not be made: {state.error}
            </p>
          )}
          <button className="button" onClick={() => setState(null)}>
            Close
          </button>
        </div>
      )}
    </>
  );
}
