import "./styles.css";
import { StrictMode, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { TopBar, WorkspaceShell } from "./components/Shell";
import { Spinner, ToastProvider } from "./components/ui";
import { match, navigate, RouterProvider, useLocation } from "./lib/router";
import { SessionProvider, useSession } from "./lib/session";
import { Account, Invite, Legal } from "./pages/Account";
import Audit, { Activity, Usage } from "./pages/Audit";
import Connect from "./pages/Connect";
import Home from "./pages/Home";
import Keys from "./pages/Keys";
import Primitive from "./pages/Primitive";
import Primitives from "./pages/Primitives";
import SignIn from "./pages/SignIn";
import { Members, Settings, Soon } from "./pages/Team";
import Welcome, { Workspaces } from "./pages/Welcome";

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return <Spinner />;
}

function Full() {
  return (
    <div className="center-page">
      <Spinner />
    </div>
  );
}

/** Pages that need someone signed in. */
function SignedIn({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const { path, search } = useLocation();
  if (loading || !me) return <Full />;
  if (!me.user) return <Redirect to={`/signin?next=${encodeURIComponent(path + (search.toString() ? `?${search}` : ""))}`} />;
  return <>{children}</>;
}

function WorkspaceRoutes({ wid, rest }: { wid: string; rest: string }) {
  let page: ReactNode;
  const prim = match("/primitives/:pid", rest);
  if (rest === "" || rest === "/") page = <Home />;
  else if (rest === "/connect") page = <Connect />;
  else if (rest === "/primitives") page = <Primitives />;
  else if (prim) page = <Primitive key={prim.pid} pid={prim.pid!} />;
  else if (rest === "/keys") page = <Keys />;
  else if (rest === "/audit") page = <Audit />;
  else if (rest === "/usage") page = <Usage />;
  else if (rest === "/activity") page = <Activity />;
  else if (rest === "/members") page = <Members />;
  else if (rest === "/settings") page = <Settings />;
  else if (rest === "/molds") page = <Soon what="molds" />;
  else if (rest === "/agents") page = <Soon what="agents" />;
  else page = <NotFound />;
  return <WorkspaceShell wid={wid}>{page}</WorkspaceShell>;
}

function NotFound() {
  return (
    <div className="card">
      <h1>Page not found</h1>
      <p>
        <a href="/">Go to the Console</a>
      </p>
    </div>
  );
}

function Start() {
  const { me } = useSession();
  if (!me?.user) return <Full />;
  const list = me.workspaces;
  if (list.length === 0) return <Redirect to="/welcome" />;
  const last = (() => {
    try {
      return localStorage.getItem("nvx:last-workspace");
    } catch {
      return null;
    }
  })();
  const target = list.find((w) => w.id === last) ?? list.find((w) => !w.isSample) ?? list[0]!;
  return <Redirect to={`/w/${target.id}`} />;
}

function Routes() {
  const { path } = useLocation();
  const { me } = useSession();
  const ws = path.match(/^\/w\/([0-9a-f-]{36})(\/.*)?$/i);
  useEffect(() => {
    if (ws?.[1]) {
      try {
        localStorage.setItem("nvx:last-workspace", ws[1]);
      } catch {
        /* storage unavailable */
      }
    }
  }, [ws?.[1]]);
  useEffect(() => {
    document.title = path.startsWith("/signin") ? "Sign in · Neuvex Console" : "Neuvex Console";
  }, [path]);

  if (path === "/signin") {
    if (me?.user) return <Redirect to={new URLSearchParams(window.location.search).get("next") ?? "/"} />;
    return <SignIn />;
  }
  if (path === "/terms") return <Legal page="terms" />;
  if (path === "/privacy") return <Legal page="privacy" />;
  const invite = match("/invite/:token", path);
  if (invite) return <Invite token={invite.token!} />;

  let page: ReactNode;
  if (path === "/") page = <Start />;
  else if (path === "/welcome") page = <Welcome />;
  else if (path === "/account") page = <Account />;
  else if (path === "/workspaces")
    page = (
      <>
        <TopBar />
        <main className="main narrow">
          <Workspaces />
        </main>
      </>
    );
  else if (ws) page = <WorkspaceRoutes wid={ws[1]!.toLowerCase()} rest={ws[2] ?? ""} />;
  else
    page = (
      <>
        <TopBar />
        <main className="main narrow">
          <NotFound />
        </main>
      </>
    );
  return <SignedIn>{page}</SignedIn>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider>
      <SessionProvider>
        <ToastProvider>
          <Routes />
        </ToastProvider>
      </SessionProvider>
    </RouterProvider>
  </StrictMode>,
);
