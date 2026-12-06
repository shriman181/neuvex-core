import { useState } from "react";
import type { ContractRules } from "@neuvex/contracts";
import { Badge, Button, Card, Code, Decision, Empty, ErrorBox, Field, Modal, Notice, PageHead, Spinner } from "../components/ui";
import { useWorkspace } from "../components/Shell";
import { api, errText, useApi, type AuditRow, type PrimitiveSummary } from "../lib/api";
import { ago, daysAgo, fmtDate, fmtTime, plural, reasonText, today } from "../lib/format";

interface Page {
  from: string;
  to: string;
  events: AuditRow[];
  next: string | null;
}

const CSV_COLUMNS = ["id", "ts", "primitive", "action", "decision", "reason", "detail", "endUserRef", "keyPrefix", "contractVersion", "latencyMs", "scopes", "requestedFields", "redactedFields", "requestId", "sessionId"] as const;

function csvCell(v: unknown): string {
  const s = Array.isArray(v) ? v.join(" ") : v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function Audit() {
  const { home } = useWorkspace();
  const wid = home.workspace.id;
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(today());
  const [primitive, setPrimitive] = useState("");
  const [decision, setDecision] = useState("");
  const [endUser, setEndUser] = useState("");
  const [query, setQuery] = useState(() => new URLSearchParams({ from: daysAgo(6), to: today() }).toString());
  const [more, setMore] = useState<AuditRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const prims = useApi<{ primitives: PrimitiveSummary[] }>(`/w/${wid}/primitives`);
  const { data, error, loading, reload } = useApi<Page>(`/w/${wid}/audit?${query}`, [query]);
  const rows = [...(data?.events ?? []), ...more];
  const cursor = more.length ? next : data?.next ?? null;

  const apply = () => {
    const p = new URLSearchParams({ from, to });
    if (primitive) p.set("primitive", primitive);
    if (decision) p.set("decision", decision);
    if (endUser.trim()) p.set("end_user", endUser.trim());
    setMore([]);
    setNext(null);
    setQuery(p.toString());
  };

  const exportCsv = async () => {
    setExporting(true);
    setExportErr(null);
    try {
      const all: AuditRow[] = [];
      let before: string | null = null;
      do {
        const page: Page = await api<Page>(`/w/${wid}/audit?${query}&limit=5000${before ? `&before=${before}` : ""}`);
        all.push(...page.events);
        before = page.next;
      } while (before && all.length < 100_000);
      const lines = [CSV_COLUMNS.join(","), ...all.slice(0, 100_000).map((r) => CSV_COLUMNS.map((c) => csvCell((r as unknown as Record<string, unknown>)[c])).join(","))];
      const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      const q = new URLSearchParams(query);
      a.download = `neuvex-audit-${home.workspace.slug}-${q.get("from")}-to-${q.get("to")}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setExportErr(errText(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHead
        title="Audit log"
        lede="Every gateway decision for this workspace. The log is append-only: nothing can edit or delete a row, and each finished day is sealed with a hash chained to the day before."
        actions={
          <Button busy={exporting} onClick={exportCsv}>
            Export CSV
          </Button>
        }
      />
      {exportErr ? <Notice tone="red">{exportErr}</Notice> : null}
      <Card>
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <Field label="From">
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Primitive">
            <select value={primitive} onChange={(e) => setPrimitive(e.target.value)}>
              <option value="">All</option>
              {prims.data?.primitives.map((p) => (
                <option key={p.id}>{p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Decision">
            <select value={decision} onChange={(e) => setDecision(e.target.value)}>
              <option value="">All</option>
              <option value="allowed">Allowed</option>
              <option value="denied">Denied</option>
            </select>
          </Field>
          <Field label="End user">
            <input value={endUser} onChange={(e) => setEndUser(e.target.value)} placeholder="user_42" />
          </Field>
          <Button kind="primary" type="submit">
            Apply
          </Button>
        </form>
        <p className="muted small">Dates are in UTC. Request and response bodies are never stored, so the log can't show your data.</p>
      </Card>
      {error ? <ErrorBox error={error} onRetry={reload} /> : null}
      {loading && !data ? <Spinner /> : null}
      {data ? (
        <Card actions={<Button kind="ghost" onClick={() => void reload()}>Refresh</Button>} title={plural(rows.length, "decision") + (cursor ? "+" : "")}>
          {rows.length === 0 ? (
            <Empty title="No decisions match">Try a wider date range, or run a check from a primitive's test bench.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Primitive</th>
                    <th>Action</th>
                    <th>Decision</th>
                    <th className="hide-sm">Reason</th>
                    <th className="hide-sm">End user</th>
                    <th className="hide-sm">Key</th>
                    <th className="hide-sm">Contract</th>
                    <th className="hide-sm right">ms</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => (
                    <tr key={e.id} className="row-link" onClick={() => setOpen(e.id)} tabIndex={0} onKeyDown={(k) => k.key === "Enter" && setOpen(e.id)}>
                      <td className="nowrap small">{fmtTime(e.ts)}</td>
                      <td>
                        <code>{e.primitive}</code>
                      </td>
                      <td>{e.action}</td>
                      <td>
                        <Decision value={e.decision} />
                      </td>
                      <td className="hide-sm small">{reasonText(e.reason)}</td>
                      <td className="hide-sm small mono">{e.endUserRef ?? "—"}</td>
                      <td className="hide-sm small mono">{e.keyPrefix ? `${e.keyPrefix}…` : "—"}</td>
                      <td className="hide-sm small">{e.contractVersion ? `v${e.contractVersion}` : "—"}</td>
                      <td className="hide-sm small right">{e.latencyMs ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {cursor ? (
            <Button
              onClick={async () => {
                const page = await api<Page>(`/w/${wid}/audit?${query}&before=${cursor}`);
                setMore([...more, ...page.events]);
                setNext(page.next);
              }}
            >
              Load more
            </Button>
          ) : null}
        </Card>
      ) : null}
      <Checkpoints />
      {open ? <EventDetail id={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function EventDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { home } = useWorkspace();
  const { data, error } = useApi<{ event: AuditRow; rules: ContractRules | null }>(`/w/${home.workspace.id}/audit/${id}`);
  const e = data?.event;
  const list = (v: string[] | undefined) => (v && v.length ? v.map((x) => <code key={x} className="pill">{x}</code>) : <span className="muted">none</span>);
  return (
    <Modal title={`Decision #${id}`} onClose={onClose}>
      {error ? <ErrorBox error={error} /> : null}
      {!e ? (
        <Spinner />
      ) : (
        <>
          <div className={`verdict verdict-${e.decision === "allowed" ? "ok" : "no"}`}>
            <strong>{e.decision === "allowed" ? "Allowed" : "Denied"}</strong>
            <span>
              {e.decision === "allowed" ? "The call went ahead." : reasonText(e.reason)}
              {e.detail ? <code> {e.detail}</code> : null}
            </span>
          </div>
          <dl className="rules">
            <div className="rule-row"><dt>Time</dt><dd>{fmtTime(e.ts)} ({ago(e.ts)})</dd></div>
            <div className="rule-row"><dt>Primitive</dt><dd><code>{e.primitive}</code> · {e.action}</dd></div>
            <div className="rule-row"><dt>Fields asked for</dt><dd>{e.requestedFields?.length ? list(e.requestedFields) : <span className="muted">everything the contract allows</span>}</dd></div>
            <div className="rule-row"><dt>Fields redacted</dt><dd>{list(e.redactedFields)}</dd></div>
            <div className="rule-row"><dt>Fields removed</dt><dd>{data?.rules?.deny?.fields?.length ? list(data.rules.deny.fields) : <span className="muted">none denied</span>}{data?.rules?.allow.fields ? <span className="muted small"> · and anything outside the allowed fields</span> : null}</dd></div>
            <div className="rule-row"><dt>End user</dt><dd className="mono">{e.endUserRef ?? "—"}</dd></div>
            <div className="rule-row"><dt>Key</dt><dd className="mono">{e.keyPrefix ? `${e.keyPrefix}…` : "—"} {e.scopes?.length ? <span className="muted small">({e.scopes.join(", ")})</span> : null}</dd></div>
            <div className="rule-row"><dt>Contract</dt><dd>{e.contractVersion ? `version ${e.contractVersion}` : "none"}</dd></div>
            <div className="rule-row"><dt>Check took</dt><dd>{e.latencyMs ?? "—"} ms</dd></div>
            <div className="rule-row"><dt>Request ID</dt><dd className="mono small">{e.requestId}</dd></div>
          </dl>
          {data?.rules ? (
            <>
              <h3 className="sub">Contract version {e.contractVersion} as it ran</h3>
              <Code>{JSON.stringify(data.rules, null, 2)}</Code>
            </>
          ) : null}
        </>
      )}
    </Modal>
  );
}

function Checkpoints() {
  const { home } = useWorkspace();
  const { data, error } = useApi<{ checkpoints: Array<{ day: string; events: number; hash: string; verified: boolean | null }> }>(`/w/${home.workspace.id}/checkpoints`);
  return (
    <Card title="Daily checkpoints">
      <p className="muted small">After each UTC day ends, Neuvex hashes all of that day's decisions together with the previous day's hash. "Verifies" means the rows still match the seal today.</p>
      {error ? <ErrorBox error={error} /> : null}
      {data ? (
        data.checkpoints.length === 0 ? (
          <Empty title="No sealed days yet">The first checkpoint is written within six hours after the first full UTC day with decisions.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Decisions</th>
                  <th className="hide-sm">Hash</th>
                  <th>Check</th>
                </tr>
              </thead>
              <tbody>
                {data.checkpoints.map((c) => (
                  <tr key={c.day}>
                    <td>{fmtDate(`${c.day}T00:00:00Z`)}</td>
                    <td>{c.events}</td>
                    <td className="hide-sm mono small">{c.hash.slice(0, 24)}…</td>
                    <td>{c.verified === true ? <Badge tone="green">Verifies</Badge> : c.verified === false ? <Badge tone="red">Doesn't match</Badge> : <Badge>—</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
    </Card>
  );
}

export function Usage() {
  const { home } = useWorkspace();
  const { data, error, reload } = useApi<{ month: string; days: Array<{ day: string; calls: number }>; total: number; byPrimitive: Array<{ primitive: string; calls: number; denied: number }> }>(`/w/${home.workspace.id}/usage`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const [y, m] = data.month.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDay = new Map(data.days.map((d) => [d.day, d.calls]));
  const series = Array.from({ length: daysInMonth }, (_, i) => {
    const day = `${data.month}-${String(i + 1).padStart(2, "0")}`;
    return { day, calls: byDay.get(day) ?? 0 };
  });
  const max = Math.max(1, ...series.map((s) => s.calls));
  const monthName = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
  return (
    <>
      <PageHead title="Usage" lede={`Primitive calls through the gateway in ${monthName} (UTC). Free during the beta.`} />
      <Card title={`${data.total.toLocaleString()} calls this month`}>
        <div className="bars" role="img" aria-label={`Calls per day in ${monthName}`}>
          {series.map((s) => (
            <div key={s.day} className="bar-col" title={`${s.day}: ${s.calls} calls`}>
              <div className="bar" style={{ height: `${Math.max(s.calls ? 4 : 0, (s.calls / max) * 100)}%` }} />
              <span className="bar-label">{Number(s.day.slice(8))}</span>
            </div>
          ))}
        </div>
      </Card>
      <Card title="By primitive">
        {data.byPrimitive.length === 0 ? (
          <Empty title="No calls yet this month" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Primitive</th>
                  <th className="right">Calls</th>
                  <th className="right">Denied</th>
                </tr>
              </thead>
              <tbody>
                {data.byPrimitive.map((p) => (
                  <tr key={p.primitive}>
                    <td>
                      <code>{p.primitive}</code>
                    </td>
                    <td className="right">{p.calls.toLocaleString()}</td>
                    <td className="right">{p.denied.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

export function Activity() {
  const { home } = useWorkspace();
  const { data, error, reload } = useApi<{ activity: Array<{ id: string; ts: string; actor: string; action: string; summary: string }> }>(`/w/${home.workspace.id}/activity`);
  return (
    <>
      <PageHead title="Activity" lede="Every change made in the Console: contracts published, primitives imported, keys, members and settings." />
      {error ? <ErrorBox error={error} onRetry={reload} /> : null}
      {!data && !error ? <Spinner /> : null}
      {data ? (
        <Card>
          {data.activity.length === 0 ? (
            <Empty title="Nothing yet" />
          ) : (
            <ul className="timeline">
              {data.activity.map((a) => (
                <li key={a.id}>
                  <span className="muted small nowrap">{fmtTime(a.ts)}</span>
                  <span>
                    <strong>{a.actor}</strong> {a.summary}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </>
  );
}
