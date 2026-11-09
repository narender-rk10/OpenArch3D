/** A confirmation dialog in the app's own style, for actions that are hard to undo. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  message: string;
  /** The words on the button that goes ahead, such as "Delete project". */
  action: string;
  /** Marks the action as destructive, in red, with Cancel focused first. */
  danger?: boolean;
}

/** Ask before acting: `if (!(await confirm({ ... }))) return;`. Render the returned node once. */
export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const confirm = useCallback((next: ConfirmOptions) => {
    answer.current?.(false);
    setOptions(next);
    return new Promise<boolean>((done) => {
      answer.current = done;
    });
  }, []);

  const close = useCallback((yes: boolean) => {
    answer.current?.(yes);
    answer.current = null;
    setOptions(null);
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (options && element && !element.open) element.showModal();
  }, [options]);

  // A dialog that is still open when its page goes away answers no.
  useEffect(() => () => answer.current?.(false), []);

  const node = options ? (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-message"
      onCancel={(event) => {
        event.preventDefault();
        close(false);
      }}
      onClick={(event) => {
        // A click on the dimmed backdrop lands on the dialog itself.
        if (event.target === event.currentTarget) close(false);
      }}
    >
      <div className="confirm-body">
        <div className={`confirm-icon ${options.danger ? 'danger' : ''}`} aria-hidden="true">
          <svg viewBox="0 0 24 24">{options.danger ? <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /> : <path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10" />}</svg>
        </div>
        <h2 id="confirm-title">{options.title}</h2>
        <p id="confirm-message">{options.message}</p>
      </div>
      <div className="confirm-actions">
        <button type="button" className="button" autoFocus={options.danger} onClick={() => close(false)}>
          Cancel
        </button>
        <button type="button" className={`button confirm-yes ${options.danger ? 'danger' : 'primary'}`} autoFocus={!options.danger} onClick={() => close(true)}>
          {options.action}
        </button>
      </div>
    </dialog>
  ) : null;

  return [confirm, node];
}
