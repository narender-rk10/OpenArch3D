/**
 * F-233: what a screen shows in place of a form of its own. A line on what can be asked for, and a few
 * ideas that go into the assistant's message, to change and send there.
 */
import type { ReactNode } from 'react';
import { askAssistant } from './ask.js';

export interface Idea {
  label: string;
  /** What goes into the message. */
  words: string;
  title?: string;
}

export function Ideas({ ideas, label }: { ideas: readonly Idea[]; label: string }) {
  return (
    <div className="ask-ideas" role="group" aria-label={label}>
      {ideas.map((idea) => (
        <button key={idea.label} type="button" className="chip" title={idea.title ?? `Puts “${idea.words}” in the assistant’s message`} onClick={() => askAssistant(idea.words)}>
          {idea.label}
        </button>
      ))}
    </div>
  );
}

export function AskCard({ title, children, ideas }: { title: string; children?: ReactNode; ideas: readonly Idea[] }) {
  return (
    <section className="card ask-card">
      <h2>{title}</h2>
      {children && <p className="muted small">{children}</p>}
      <Ideas ideas={ideas} label={`Ask the assistant: ${title}`} />
    </section>
  );
}
