import { useState } from "react";
import { Badge, Button, Card, Field, Notice, PageHead, Spinner, ErrorBox } from "../components/ui";
import { TopBar } from "../components/Shell";
import { api, errText, useApi, type Region } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { useSession } from "../lib/session";

export const REGIONS: Region[] = [
  { id: "aws-ap-southeast-1", label: "Singapore" },
  { id: "aws-us-east-1", label: "US East (N. Virginia)" },
  { id: "aws-eu-central-1", label: "Frankfurt" },
];

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

export function WorkspaceFields({ name, setName, slug, setSlug, region, setRegion }: { name: string; setName: (v: string) => void; slug: string; setSlug: (v: string) => void; region: string; setRegion: (v: string) => void }) {
  const [slugTouched, setSlugTouched] = useState(false);
  return (
    <div className="grid-3">
      <Field label="Company or product name">
        <input
          value={name}
          maxLength={80}
          placeholder="Acme Mail"
          onChange={(e) => {
            setName(e.target.value);
            if (!slugTouched) setSlug(slugify(e.target.value));
          }}
        />
      </Field>
      <Field label="Short name" hint="Lower-case letters, numbers and hyphens. Names its Neon project.">
        <input
          value={slug}
          maxLength={40}
          placeholder="acme-mail"
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(e.target.value.toLowerCase());
          }}
        />
      </Field>
      <Field label="Data region" hint="Where its Neon project lives. Can't be changed later.">
        <select value={region} onChange={(e) => setRegion(e.target.value)}>
          {REGIONS.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/** Creates a workspace and starts its Neon project. Returns the new ID. */
export async function createWorkspace(name: string, slug: string, region: string): Promise<string> {
  const r = await api<{ id: string; provisioning: boolean }>("/workspaces", { body: { name, slug, region } });
  if (r.provisioning) await api(`/w/${r.id}/provision`, { body: {} }).catch(() => {});
  return r.id;
}

export default function Welcome() {
  const { me, refresh } = useSession();
  const [sample, setSample] = useState(true);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [region, setRegion] = useState(REGIONS[0]!.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = me?.user?.name.split(" ")[0] ?? "there";
  const wantsWorkspace = name.trim().length > 0;

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      let target: string | null = null;
      if (wantsWorkspace) target = await createWorkspace(name.trim(), slug.trim(), region);
      if (sample) {
        const s = await api<{ id: string }>("/workspaces/sample", { body: {} });
        target ??= s.id;
      }
      await refresh();
      navigate(target ? `/w/${target}` : "/workspaces", { replace: true });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <TopBar />
      <main className="main narrow">
        <PageHead
          title={`Welcome, ${first}.`}
          lede="A workspace is one software product on Neuvex: its primitives, contracts, keys and audit log. Start with the sample, set up your own, or both."
        />
        <Card>
          <label className="check-row big">
            <input type="checkbox" checked={sample} onChange={(e) => setSample(e.target.checked)} />
            <span>
              <strong>Add the Inboxly sample</strong> <Badge tone="accent">Recommended</Badge>
              <br />
              <span className="muted">
                A made-up email product with three published contracts, a test key and real decisions in its audit log. Try the test bench in under a minute.
              </span>
            </span>
          </label>
        </Card>
        <Card title="Your own workspace (optional)">
          <p className="muted">Each workspace gets its own Neon Postgres project. You can create up to 3 during the beta.</p>
          <WorkspaceFields name={name} setName={setName} slug={slug} setSlug={setSlug} region={region} setRegion={setRegion} />
        </Card>
        {error ? <Notice tone="red">{error}</Notice> : null}
        <div className="actions-row">
          <Button kind="primary" busy={busy} disabled={!sample && !wantsWorkspace} onClick={go}>
            Continue
          </Button>
          {!sample && !wantsWorkspace ? <span className="muted small">Tick the sample or name a workspace.</span> : null}
        </div>
      </main>
    </>
  );
}

export function Workspaces() {
  const { refresh } = useSession();
  const { data, error, reload } = useApi<{ workspaces: Array<{ id: string; slug: string; name: string; role: string; isSample: boolean; provisionStatus: string; members: number; region: string | null }>; limit: number }>("/workspaces");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [region, setRegion] = useState(REGIONS[0]!.id);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const owned = data.workspaces.filter((w) => w.role === "owner" && !w.isSample).length;
  const hasSample = data.workspaces.some((w) => w.isSample && w.role === "owner");
  return (
    <>
      <PageHead title="Workspaces" lede="Each workspace is one software product on Neuvex." />
      <div className="ws-grid">
        {data.workspaces.map((w) => (
          <Link key={w.id} to={`/w/${w.id}`} className="ws-card">
            <strong>{w.name}</strong>
            <span className="mono muted">{w.slug}</span>
            <span className="ws-meta">
              {w.isSample ? <Badge tone="accent">Sample</Badge> : <Badge tone={w.provisionStatus === "ready" ? "green" : w.provisionStatus === "failed" ? "red" : "neutral"}>{w.provisionStatus === "ready" ? "Neon ready" : w.provisionStatus}</Badge>}
              <span className="muted small">
                {w.role} · {w.members} member{w.members === 1 ? "" : "s"}
              </span>
            </span>
          </Link>
        ))}
      </div>
      {!hasSample ? (
        <Card>
          <div className="row-between">
            <span>
              <strong>Inboxly sample</strong> <span className="muted">· three published contracts and a ready test bench</span>
            </span>
            <Button
              busy={busy === "sample"}
              onClick={async () => {
                setBusy("sample");
                try {
                  const s = await api<{ id: string }>("/workspaces/sample", { body: {} });
                  await refresh();
                  navigate(`/w/${s.id}`);
                } catch (e) {
                  setErr(errText(e));
                } finally {
                  setBusy(null);
                }
              }}
            >
              Add the sample
            </Button>
          </div>
        </Card>
      ) : null}
      <Card title="New workspace">
        {owned >= data.limit ? (
          <Notice tone="amber">You've created {data.limit} workspaces, the beta limit. Delete one to make another.</Notice>
        ) : (
          <>
            <WorkspaceFields name={name} setName={setName} slug={slug} setSlug={setSlug} region={region} setRegion={setRegion} />
            {err ? <Notice tone="red">{err}</Notice> : null}
            <Button
              kind="primary"
              busy={busy === "create"}
              disabled={!name.trim() || !slug.trim()}
              onClick={async () => {
                setBusy("create");
                setErr(null);
                try {
                  const id = await createWorkspace(name.trim(), slug.trim(), region);
                  await refresh();
                  navigate(`/w/${id}`);
                } catch (e) {
                  setErr(errText(e));
                } finally {
                  setBusy(null);
                }
              }}
            >
              Create workspace
            </Button>
          </>
        )}
      </Card>
    </>
  );
}
