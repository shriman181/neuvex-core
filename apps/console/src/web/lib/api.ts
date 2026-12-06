import { useCallback, useEffect, useRef, useState } from "react";
import type { ContractRules } from "@neuvex/contracts";
import type { Role } from "../../shared/roles";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-neuvex": "1" },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError("Couldn't reach Neuvex. Check your connection and try again.", 0, "network");
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event("nvx:signed-out"));
    throw new ApiError(data?.error ?? `Request failed (${res.status}).`, res.status, data?.code ?? "error");
  }
  return data as T;
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** Loads `path` (null skips), with reload and a quiet background refresh. */
export function useApi<T = any>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const current = useRef(path);
  current.current = path;
  const load = useCallback(
    async (quiet = false) => {
      if (!path) return;
      if (!quiet) setLoading(true);
      try {
        const d = await api<T>(path);
        if (current.current === path) {
          setData(d);
          setError(null);
        }
      } catch (e) {
        if (current.current === path) setError(e instanceof ApiError ? e : new ApiError(errText(e), 0, "error"));
      } finally {
        if (current.current === path) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, ...deps],
  );
  useEffect(() => {
    setData(null);
    void load();
  }, [load]);
  return { data, error, loading, reload: () => load(true), setData };
}

// ---------------------------------------------------------------- shapes

export interface Me {
  user: { id: string; email: string; name: string; avatarUrl: string | null } | null;
  workspaces: WorkspaceSummary[];
  providers: { google: boolean; github: boolean; test: boolean };
}

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  role: Role;
  isSample: boolean;
  provisionStatus: string;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  region: string | null;
  provisionStatus: "pending" | "provisioning" | "ready" | "failed";
  provisionError: string | null;
  neonProjectId: string | null;
  isSample: boolean;
  role: Role;
  createdAt: string;
}

export interface Region {
  id: string;
  label: string;
}

export interface Home {
  workspace: Workspace;
  regions: Region[];
  provisioningAvailable: boolean;
  gatewayUrl: string;
  checklist: { connected: boolean; published: boolean; key: boolean; call: boolean };
  counts: { primitives: number; published: number; keys: number; members: number };
  recent: AuditRow[];
}

export interface PrimitiveSummary {
  id: string;
  name: string;
  description: string;
  version: number | null;
  publishedAt: string | null;
  rules: ContractRules | null;
  hasDraft: boolean;
  draftUpdatedAt: string | null;
  source: { method: string; path: string } | null;
}

export interface Version {
  version: number;
  rules: ContractRules;
  publishedAt: string;
  publishedBy: string;
  note: string;
}

export interface PrimitiveDetail {
  primitive: {
    id: string;
    name: string;
    description: string;
    createdAt: string;
    source: { method: string; path: string; operationId: string | null; responseFields: string[] } | null;
  };
  versions: Version[];
  draft: { rules: ContractRules; updatedAt: string; updatedBy: string } | null;
}

export interface AuditRow {
  id: string;
  ts: string;
  primitive: string;
  action: string;
  decision: "allowed" | "denied";
  reason: string;
  detail?: string | null;
  endUserRef?: string | null;
  end_user_ref?: string | null;
  keyPrefix?: string | null;
  contractVersion?: number | null;
  contract_version?: number | null;
  latencyMs?: number | null;
  latency_ms?: number | null;
  scopes?: string[];
  requestedFields?: string[];
  redactedFields?: string[];
  requestId?: string;
  sessionId?: string | null;
}

export interface Key {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  kind: "user" | "test_bench";
  creator: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
