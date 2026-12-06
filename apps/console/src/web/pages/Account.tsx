import { useState } from "react";
import { Badge, Button, Card, ErrorBox, Notice, PageHead, Spinner } from "../components/ui";
import { Logo, TopBar } from "../components/Shell";
import { api, errText, useApi } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { useSession } from "../lib/session";

export function Account() {
  const { me, refresh } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!me?.user) return <Spinner />;
  return (
    <>
      <TopBar />
      <main className="main narrow">
        <PageHead title="Account" />
        <Card>
          <dl className="rules">
            <div className="rule-row">
              <dt>Name</dt>
              <dd>{me.user.name}</dd>
            </div>
            <div className="rule-row">
              <dt>Email</dt>
              <dd>{me.user.email}</dd>
            </div>
            <div className="rule-row">
              <dt>Workspaces</dt>
              <dd>
                {me.workspaces.length === 0 ? (
                  <span className="muted">none</span>
                ) : (
                  me.workspaces.map((w) => (
                    <div key={w.id}>
                      <Link to={`/w/${w.id}`}>{w.name}</Link> <span className="muted small">{w.role}</span> {w.isSample ? <Badge tone="accent">Sample</Badge> : null}
                    </div>
                  ))
                )}
              </dd>
            </div>
          </dl>
          <p className="muted small">Your name and email come from Google or GitHub when you sign in.</p>
        </Card>
        {err ? <Notice tone="red">{err}</Notice> : null}
        <Card title="Your data">
          <div className="actions-row">
            <a className="btn btn-secondary" href="/api/account/export" download>
              Export my data (JSON)
            </a>
            <Button
              busy={busy === "out"}
              onClick={async () => {
                setBusy("out");
                await api("/auth/signout", { body: { everywhere: true } }).catch(() => {});
                await refresh();
                navigate("/signin", { replace: true });
              }}
            >
              Sign out everywhere
            </Button>
          </div>
        </Card>
        <Card title="Delete my account" className="danger-zone">
          <p className="muted">
            Deletes your account and every workspace where you're the only member. You can't delete it while you're the only owner of a workspace that has other members.
          </p>
          <Button
            kind="danger"
            busy={busy === "delete"}
            onClick={async () => {
              if (!window.confirm("Delete your Neuvex account? This can't be undone.")) return;
              setBusy("delete");
              setErr(null);
              try {
                await api("/account", { method: "DELETE" });
                await refresh();
                navigate("/signin", { replace: true });
              } catch (e) {
                setErr(errText(e));
                setBusy(null);
              }
            }}
          >
            Delete my account
          </Button>
        </Card>
      </main>
    </>
  );
}

export function Invite({ token }: { token: string }) {
  const { me, refresh } = useSession();
  const { data, error } = useApi<{ workspaceName: string; role: string; status: string }>(`/invites/${token}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="center-page">
      <Logo />
      <Card>
        {error ? (
          <ErrorBox error={error.status === 404 ? new Error("This invite link isn't valid. Check you copied all of it.") : error} />
        ) : !data ? (
          <Spinner />
        ) : (
          <>
            <h1>Join {data.workspaceName}</h1>
            <p className="lede">
              You've been invited as <strong>{data.role}</strong> on Neuvex.
            </p>
            {data.status !== "open" ? (
              <Notice tone="amber">{data.status === "expired" ? "This invite has expired. Ask for a new link." : "This invite has already been used or was revoked."}</Notice>
            ) : !me?.user ? (
              <a className="btn btn-primary" href={`/signin?next=${encodeURIComponent(`/invite/${token}`)}`}>
                Sign in to accept
              </a>
            ) : (
              <>
                <p className="muted small">Signed in as {me.user.email}.</p>
                {err ? <Notice tone="red">{err}</Notice> : null}
                <Button
                  kind="primary"
                  busy={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    try {
                      const r = await api<{ workspaceId: string }>(`/invites/${token}/accept`, { body: {} });
                      await refresh();
                      navigate(`/w/${r.workspaceId}`, { replace: true });
                    } catch (e) {
                      setErr(errText(e));
                      setBusy(false);
                    }
                  }}
                >
                  Accept and join
                </Button>
              </>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

export function Legal({ page }: { page: "terms" | "privacy" }) {
  return (
    <div className="center-page legal">
      <Logo />
      {page === "terms" ? (
        <Card>
          <h1>Terms of use</h1>
          <p className="muted small">Draft, December 2026. Plain-language; to be reviewed by a lawyer before paid plans.</p>
          <h2>The service</h2>
          <p>Neuvex lets a software company describe what AI agents may do with its product, check agent calls against those rules, and keep a record of every decision. During the beta the Console is free and comes with no service-level promise.</p>
          <h2>Your account</h2>
          <p>You sign in with Google or GitHub. Keep your API keys secret and on your servers. You're responsible for what's done with keys you create.</p>
          <h2>Your data</h2>
          <p>You own your contracts, primitive names and audit records. We use them only to run Neuvex for you. The gateway never stores request or response bodies.</p>
          <h2>Fair use</h2>
          <p>Don't use Neuvex to break the law, attack other systems, or overload the service. We may suspend accounts that do, and will tell you why.</p>
          <h2>Changes and ending</h2>
          <p>We'll tell you before changing these terms in a way that matters. You can export your data and delete your account at any time from the Account page.</p>
          <h2>Contact</h2>
          <p>
            Neuvex, Mumbai, India · <a href="mailto:operations@neuvex.cloud">operations@neuvex.cloud</a>
          </p>
        </Card>
      ) : (
        <Card>
          <h1>Privacy notice</h1>
          <p className="muted small">Draft, December 2026. Plain-language; to be reviewed by a lawyer before paid plans.</p>
          <h2>What we keep</h2>
          <ul>
            <li>Your name, email address and profile picture link, from Google or GitHub.</li>
            <li>The workspaces you belong to, your role, and the changes you make in the Console.</li>
            <li>For each gateway decision: time, primitive, action, decision, reason, the end-user ID your system sent, the key prefix and timing. Never the request or response data.</li>
          </ul>
          <h2>Where it lives</h2>
          <p>In Neon Postgres (AWS Singapore) for the Console, and in each workspace's own Neon project in the region chosen for it. The Console and gateway run on Cloudflare.</p>
          <h2>Cookies</h2>
          <p>One cookie keeps you signed in, and a short-lived one protects the sign-in itself. No tracking or advertising cookies.</p>
          <h2>Your choices</h2>
          <p>Export your data or delete your account from the Account page. Audit records follow each workspace's retention period.</p>
          <h2>Contact</h2>
          <p>
            <a href="mailto:operations@neuvex.cloud">operations@neuvex.cloud</a>
          </p>
        </Card>
      )}
      <p>
        <Link to="/">Back to the Console</Link>
      </p>
    </div>
  );
}
