import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type Me } from "./api";

interface SessionValue {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<Me | null>;
}

const SessionContext = createContext<SessionValue>({ me: null, loading: true, refresh: async () => null });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const m = await api<Me>("/me");
      setMe(m);
      return m;
    } catch {
      setMe((prev) => prev ?? { user: null, workspaces: [], providers: { google: false, github: false, test: false } });
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const onOut = () => void refresh();
    window.addEventListener("nvx:signed-out", onOut);
    return () => window.removeEventListener("nvx:signed-out", onOut);
  }, [refresh]);
  return <SessionContext.Provider value={{ me, loading, refresh }}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
