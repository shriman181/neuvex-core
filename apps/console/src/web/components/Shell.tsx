import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { can, ROLE_LABELS, type Permission } from "../../shared/roles";
import { api, useApi, type Home } from "../lib/api";
import { Link, navigate, useLocation } from "../lib/router";
import { useSession } from "../lib/session";
import { Badge, ErrorBox, Spinner } from "./ui";

export function Logo() {
  return (
    <Link to="/" className="brand" aria-label="Neuvex Console, home">
      <svg className="mark" viewBox="0 0 18 18" aria-hidden>
        <rect x="1" y="1" width="7" height="16" rx="2" fill="#4F46E5" />
        <rect x="10" y="1" width="7" height="16" rx="2" fill="#10B981" />
        <path d="M4.5 3.5 L13.5 14.5" stroke="#fff" strokeWidth="2.2" />
      </svg>
      Neuvex <span className="product">Console</span>
    </Link>
  );
}

function UserMenu() {
  const { me, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const { path } = useLocation();
  useEffect(() => setOpen(false), [path]);
  if (!me?.user) return null;
  const initials = me.user.name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <div className="menu">
      <button type="button" className="avatar-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {me.user.avatarUrl ? <img src={me.user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : <span className="avatar">{initials}</span>}
        <span className="hide-sm">{me.user.name}</span>
      </button>
      {open ? (
        <div className="menu-pop" role="menu">
          <div className="menu-who">
            <strong>{me.user.name}</strong>
            <span>{me.user.email}</span>
          </div>
          <Link to="/workspaces" role="menuitem">
            Workspaces
          </Link>
          <Link to="/account" role="menuitem">
            Account
          </Link>
          <a href="https://neuvex-playground.neuvex.workers.dev" target="_blank" rel="noopener noreferrer" role="menuitem">
            Playground ↗
          </a>
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              await api("/auth/signout", { body: {} }).catch(() => {});
              await refresh();
              navigate("/signin", { replace: true });
            }}
          >
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function TopBar({ children }: { children?: ReactNode }) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <Logo />
        {children}
      </div>
      <UserMenu />
    </header>
  );
}

// ---------------------------------------------------------------- workspace shell

interface WorkspaceValue {
  home: Home;
  reload: () => Promise<void>;
  can: (p: Permission) => boolean;
  base: string;
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

export function useWorkspace(): WorkspaceValue {
  const v = useContext(WorkspaceContext);
  if (!v) throw new Error("useWorkspace outside a workspace");
  return v;
}

const NAV: Array<{ to: string; label: string; perm?: Permission; soon?: boolean }> = [
  { to: "", label: "Home" },
  { to: "/connect", label: "Connect your app", perm: "contracts.edit" },
  { to: "/primitives", label: "Primitives" },
  { to: "/keys", label: "API keys", perm: "keys.manage" },
  { to: "/audit", label: "Audit log", perm: "audit.read" },
  { to: "/usage", label: "Usage", perm: "audit.read" },
  { to: "/activity", label: "Activity", perm: "activity.read" },
  { to: "/members", label: "Members", perm: "members.manage" },
  { to: "/settings", label: "Settings" },
  { to: "/molds", label: "Molds", soon: true },
  { to: "/agents", label: "Agents", soon: true },
];

function Switcher({ current }: { current: string }) {
  const { me } = useSession();
  const list = me?.workspaces ?? [];
  return (
    <label className="switcher">
      <span className="sr-only">Workspace</span>
      <select
        value={current}
        onChange={(e) => {
          if (e.target.value === "__all") navigate("/workspaces");
          else navigate(`/w/${e.target.value}`);
        }}
      >
        {list.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
            {w.isSample ? " · sample" : ""}
          </option>
        ))}
        <option value="__all">All workspaces…</option>
      </select>
    </label>
  );
}

export function WorkspaceShell({ wid, children }: { wid: string; children: ReactNode }) {
  const { data, error, reload } = useApi<Home>(`/w/${wid}`);
  const { path } = useLocation();
  const base = `/w/${wid}`;
  const { refresh } = useSession();

  // While the Neon project is being created, keep the workspace fresh.
  const status = data?.workspace.provisionStatus;
  useEffect(() => {
    if (status !== "provisioning") return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [status, reload]);
  useEffect(() => {
    if (status === "ready") void refresh();
  }, [status, refresh]);

  if (error) {
    return (
      <>
        <TopBar />
        <main className="main narrow">
          {error.status === 404 ? (
            <div className="card">
              <h1>Workspace not found</h1>
              <p className="lede">It doesn't exist, or you aren't a member of it.</p>
              <p>
                <Link to="/workspaces">See your workspaces</Link>
              </p>
            </div>
          ) : (
            <ErrorBox error={error} onRetry={reload} />
          )}
        </main>
      </>
    );
  }
  if (!data) {
    return (
      <>
        <TopBar />
        <main className="main">
          <Spinner />
        </main>
      </>
    );
  }
  const role = data.workspace.role;
  const value: WorkspaceValue = { home: data, reload, can: (p) => can(role, p), base };
  const items = NAV.filter((n) => !n.perm || can(role, n.perm));
  return (
    <WorkspaceContext.Provider value={value}>
      <TopBar>
        <Switcher current={wid} />
      </TopBar>
      <div className="layout">
        <nav className="sidenav" aria-label="Workspace">
          <div className="ws-id">
            <strong>{data.workspace.name}</strong>
            <span>
              {data.workspace.isSample ? <Badge tone="accent">Sample</Badge> : null} {ROLE_LABELS[role]}
            </span>
          </div>
          <ul>
            {items.map((n) => {
              const to = `${base}${n.to}`;
              const active = n.to === "" ? path === base : path === to || path.startsWith(`${to}/`);
              return (
                <li key={n.to}>
                  <Link to={to} className={active ? "is-active" : ""} aria-current={active ? "page" : undefined}>
                    {n.label}
                    {n.soon ? <span className="soon">Soon</span> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <main className="main">{children}</main>
      </div>
    </WorkspaceContext.Provider>
  );
}
