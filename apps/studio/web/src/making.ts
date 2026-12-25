/**
 * F-233: files the assistant is making (adverts, videos, pictures), so the page they belong to can show
 * how far they are and say when one failed. Kept in the browser: a page opened later still finds them.
 */
export const MAKING_EVENT = 'oa3d:making';
/** The tools whose files the Marketing tab shows, as the person would name them. */
export const MARKETING_JOBS: Record<string, string> = { create_marketing: 'Advert', compose_video: 'Video', create_pictures: 'Pictures' };

/** Where the Photo-real step finds the Blender job it is to follow. */
export const PHOTOS_KEY = (projectId: string) => `photos:${projectId}`;
export function followPhotos(projectId: string, jobId: string): void {
  try {
    localStorage.setItem(PHOTOS_KEY(projectId), jobId);
  } catch {
    /* private window: the pictures still show when the page is opened again */
  }
}

export interface Making {
  jobId: string;
  name: string;
}

const key = (projectId: string) => `making:${projectId}`;

export function making(projectId: string): Making[] {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(key(projectId)) ?? '[]');
    return Array.isArray(found) ? found.filter((m): m is Making => typeof m?.jobId === 'string' && typeof m?.name === 'string') : [];
  } catch {
    return [];
  }
}

function keep(projectId: string, list: Making[]): void {
  try {
    if (list.length > 0) localStorage.setItem(key(projectId), JSON.stringify(list.slice(-20)));
    else localStorage.removeItem(key(projectId));
  } catch {
    /* private window: not remembered */
  }
  window.dispatchEvent(new Event(MAKING_EVENT));
}

export const startMaking = (projectId: string, made: Making) => keep(projectId, [...making(projectId).filter((m) => m.jobId !== made.jobId), made]);
export const doneMaking = (projectId: string, jobId: string) => keep(projectId, making(projectId).filter((m) => m.jobId !== jobId));
