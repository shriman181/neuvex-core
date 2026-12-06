import { useState } from "react";
import { Badge, Button, Card, Decision, Empty, Notice, PageHead } from "../components/ui";
import { useWorkspace } from "../components/Shell";
import { api, errText } from "../lib/api";
import { ago, reasonText } from "../lib/format";
import { Link } from "../lib/router";

const REGION_LABEL: Record<string, string> = {
  "aws-ap-southeast-1": "Singapore",
  "aws-us-east-1": "US East",
  "aws-eu-central-1": "Frankfurt",
};

export function NeonProject() {
  const { home, reload, can } = useWorkspace();
  const ws = home.workspace;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (ws.isSample) return null;
  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(`/w/${ws.id}/provision`, { body: {} });
      await reload();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const region = ws.region ? REGION_LABEL[ws.region] ?? ws.region : "Singapore";
  const steps = ["Create the Neon project", "Apply the Neuvex template and gateway login", "Create the fixtures branch"];
  return (
    <Card title="Neon project" actions={<Badge tone={ws.provisionStatus === "ready" ? "green" : ws.provisionStatus === "failed" ? "red" : "neutral"}>{ws.provisionStatus === "ready" ? "Ready" : ws.provisionStatus === "provisioning" ? "Setting up" : ws.provisionStatus === "failed" ? "Failed" : "Not started"}</Badge>}>
      {ws.provisionStatus === "ready" ? (
        <p className="muted">
          This workspace has its own Neon Postgres project, <code>nvx-{ws.slug}</code>, in {region}, with a <code>production</code> branch and a schema-only <code>fixtures</code> branch for agent sandboxes.
        </p>
      ) : ws.provisionStatus === "provisioning" ? (
        <>
          <ol className="steps">
            {steps.map((s) => (
              <li key={s}>
                <span className="spin" aria-hidden /> {s}
              </li>
            ))}
          </ol>
          <p className="muted small">Takes under a minute. You can keep working meanwhile.</p>
        </>
      ) : ws.provisionStatus === "failed" ? (
        <>
          <Notice tone="red">Setting up the Neon project stopped: {ws.provisionError ?? "unknown error"}</Notice>
          {can("settings.edit") ? (
            <Button busy={busy} onClick={start}>
              Retry
            </Button>
          ) : null}
        </>
      ) : home.provisioningAvailable ? (
        <>
          <p className="muted">Each workspace gets its own Neon Postgres project in {region} for its audit log and, from release 2, its molds' data.</p>
          {can("settings.edit") ? (
            <Button kind="primary" busy={busy} onClick={start}>
              Create the Neon project
            </Button>
          ) : null}
        </>
      ) : (
        <p className="muted">Neon projects per workspace aren't switched on for this Console yet. Everything else works without one.</p>
      )}
      {err ? <Notice tone="red">{err}</Notice> : null}
    </Card>
  );
}

export default function Home() {
  const { home, base, can } = useWorkspace();
  const ws = home.workspace;
  const c = home.checklist;
  const steps = [
    { done: c.connected, title: "Connect your app", text: "Import your OpenAPI file, or add primitives by hand.", to: `${base}/connect`, perm: can("contracts.edit") },
    { done: c.published, title: "Publish a contract", text: "Say what an agent may do with each primitive.", to: `${base}/primitives`, perm: true },
    { done: c.key, title: "Create an API key", text: "Your backend uses it to ask the gateway.", to: `${base}/keys`, perm: can("keys.manage") },
    { done: c.call, title: "Make the first checked call", text: "Run the Quick start curl with your key.", to: `${base}/keys`, perm: can("keys.manage") },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <>
      <PageHead
        title={ws.name}
        lede={
          ws.isSample
            ? "The Inboxly sample: a made-up email product with three published contracts. Open a primitive and use its test bench, then read the result in the audit log."
            : "Say what AI agents may do with each part of your product, prove it with a checked call, and see every decision."
        }
      />
      {ws.isSample ? (
        <Notice tone="accent">
          <span>
            Start here: open <Link to={`${base}/primitives`}>email.list_messages</Link>, choose <strong>Test bench</strong> and run it. Sender addresses come back as <code>[redacted]</code>.
          </span>
        </Notice>
      ) : null}
      <div className="grid-2">
        <Card title="Set up" actions={<span className="muted small">{doneCount} of 4 done</span>}>
          <ol className="checklist">
            {steps.map((s) => (
              <li key={s.title} className={s.done ? "is-done" : ""}>
                <span className="tick" aria-label={s.done ? "Done" : "Not done"}>
                  {s.done ? "✓" : ""}
                </span>
                <span>
                  {s.perm ? <Link to={s.to}>{s.title}</Link> : <strong>{s.title}</strong>}
                  <br />
                  <span className="muted small">{s.text}</span>
                </span>
              </li>
            ))}
          </ol>
        </Card>
        <div className="stack">
          <NeonProject />
          <Card title="At a glance">
            <dl className="stats">
              <div>
                <dt>Primitives</dt>
                <dd>{home.counts.primitives}</dd>
              </div>
              <div>
                <dt>Published</dt>
                <dd>{home.counts.published}</dd>
              </div>
              <div>
                <dt>Your keys</dt>
                <dd>{home.counts.keys}</dd>
              </div>
              <div>
                <dt>Members</dt>
                <dd>{home.counts.members}</dd>
              </div>
            </dl>
          </Card>
        </div>
      </div>
      {can("audit.read") ? (
        <Card title="Latest decisions" actions={<Link to={`${base}/audit`}>Audit log →</Link>}>
          {home.recent.length === 0 ? (
            <Empty title="No decisions yet">Calls through the gateway, including the test bench, appear here within seconds.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Primitive</th>
                    <th>Action</th>
                    <th>Decision</th>
                    <th className="hide-sm">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {home.recent.map((e) => (
                    <tr key={e.id}>
                      <td className="nowrap">{ago(e.ts)}</td>
                      <td>
                        <code>{e.primitive}</code>
                      </td>
                      <td>{e.action}</td>
                      <td>
                        <Decision value={e.decision} />
                      </td>
                      <td className="hide-sm muted">{reasonText(e.reason)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </>
  );
}
