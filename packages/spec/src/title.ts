/**
 * F-216: a short project name from what a person wrote, so the header, the projects list and the film's title card
 * read "2-bed apartment" rather than the first 70 characters of the brief. Rules only, no model.
 *   "Design a 2-bed apartment, ~90 m2, open kitchen, master bedroom with…"  →  "2-bed apartment"
 *   "A 12 hectare township: towers and flats, offices, shops…"              →  "12 hectare township"
 */
const ASKING = /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:i\s+(?:want|need|would\s+like)(?:\s+to\s+(?:build|design|make|have|plan))?|we\s+(?:want|need)(?:\s+to\s+(?:build|design|make|plan))?|design|build|make|create|draw|plan|generate|give\s+me|show\s+me)\s+(?:me\s+)?/i;
const ARTICLE = /^(?:a|an|the|my|our|one)\s+/i;
const MAX = 40;

export function shortTitle(brief: string, fallback = 'New project'): string {
  const first = brief.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  // The first clause: up to a comma, colon, full stop, dash, bracket, or "with" / "for" / "that".
  let name = first.split(/[,:;.()–—]|\s-\s|\s+(?:with|for|that|which|where|having|including)\s+/i)[0]!.trim();
  name = name.replace(ASKING, '').replace(ARTICLE, '').trim();
  if (name.length > MAX) {
    const cut = name.slice(0, MAX);
    name = `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).trim()}…`;
  }
  if (name.length < 3) return fallback;
  return name.charAt(0).toUpperCase() + name.slice(1);
}
