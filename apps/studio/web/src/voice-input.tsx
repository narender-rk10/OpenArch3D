/**
 * F-186: speaking instead of typing. The microphone button in the chat fills the message box with what
 * was said; the walkthrough, which runs sandboxed and cannot reach the microphone, asks this page to
 * listen and hands what was heard to it.
 */
import { useRef, useState } from 'react';
import { canListen, listen } from '@openarch3d/tour/voice';

/** Hear one phrase and send it, or why nothing was heard, to a walkthrough frame. */
export function answerTourVoice(event: MessageEvent, frame: Window | null | undefined): boolean {
  if (event.data?.type !== 'tour-voice-wanted' || !frame || event.source !== frame) return false;
  if (!canListen()) {
    frame.postMessage({ type: 'tour-voice', error: 'This browser cannot hear speech. Chrome and Edge can.' }, '*');
    return true;
  }
  listen()
    .heard.then((text) => frame.postMessage({ type: 'tour-voice', text }, '*'))
    .catch((error: Error) => frame.postMessage({ type: 'tour-voice', error: error.message }, '*'));
  return true;
}

export function MicButton({ onHeard, disabled }: { onHeard: (text: string) => void; disabled?: boolean }) {
  const [state, setState] = useState<'idle' | 'listening' | string>('idle');
  const stop = useRef<(() => void) | null>(null);
  if (!canListen()) return null;
  const listening = state === 'listening';
  return (
    <button
      type="button"
      className={`button ${listening ? 'primary' : ''}`}
      aria-label={listening ? 'Stop listening' : 'Speak your message'}
      aria-pressed={listening}
      title={listening ? 'Listening… click to stop' : state !== 'idle' ? state : 'Speak instead of typing'}
      disabled={disabled}
      onClick={() => {
        if (listening) {
          stop.current?.();
          setState('idle');
          return;
        }
        const heard = listen();
        stop.current = heard.stop;
        setState('listening');
        heard.heard
          .then((text) => {
            setState('idle');
            if (text.trim()) onHeard(text.trim());
          })
          .catch((error: Error) => setState(error.message));
      }}
    >
      {listening ? '■' : '🎤'}
    </button>
  );
}
