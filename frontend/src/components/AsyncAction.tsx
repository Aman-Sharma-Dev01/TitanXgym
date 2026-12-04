import React, { createContext, useContext, useRef, useState } from 'react';

function useAction() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<unknown>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Please try again.'); }
    finally { locked.current = false; setBusy(false); }
  }
  return { run, busy, error };
}

export function AsyncButton({ action, children, disabled, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { action: () => Promise<unknown> }) {
  const { run, busy, error } = useAction();
  return <><button {...props} disabled={disabled || busy} aria-busy={busy} onClick={() => void run(action)}>
    {children}
  </button>{error && <span role="alert" className="text-xs text-red-300">{error}</span>}</>;
}

const Submitting = createContext(false);
export function SubmitButton({ disabled, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const busy = useContext(Submitting);
  return <button {...props} type="submit" disabled={disabled || busy} aria-busy={busy} />;
}

export function AsyncForm({ submit, children, ...props }: React.FormHTMLAttributes<HTMLFormElement> & { submit: (e: React.FormEvent<HTMLFormElement>) => Promise<unknown> }) {
  const { run, busy, error } = useAction();
  return <form {...props} aria-busy={busy} onSubmit={e => { e.preventDefault(); void run(() => submit(e)); }}>
    <Submitting.Provider value={busy}>{children}</Submitting.Provider>
    {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
  </form>;
}
