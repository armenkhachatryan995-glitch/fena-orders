import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { readSession, removeSession, writeSession } from './storage';

const EMAIL_KEY = 'fena.email';

interface Session {
  /** The email the customer identified with, or null before the email gate. */
  email: string | null;
  signIn: (email: string) => void;
  signOut: () => void;
}

const SessionContext = createContext<Session | null>(null);

/**
 * "Who is shopping" for this browser tab. There is no login in this
 * assessment: the email identifies the customer, exactly as the brief says.
 * sessionStorage (not localStorage) so it ends with the tab.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState<string | null>(() => {
    const stored = readSession<unknown>(EMAIL_KEY);
    return typeof stored === 'string' ? stored : null;
  });

  const signIn = useCallback((next: string) => {
    writeSession(EMAIL_KEY, next);
    setEmail(next);
  }, []);

  const signOut = useCallback(() => {
    removeSession(EMAIL_KEY);
    setEmail(null);
  }, []);

  const session = useMemo(() => ({ email, signIn, signOut }), [email, signIn, signOut]);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}
