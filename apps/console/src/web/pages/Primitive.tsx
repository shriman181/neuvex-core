import { useEffect, useMemo, useState } from "react";
import { evaluate, shape, type ContractRules } from "@neuvex/contracts";
import { sampleDataFor } from "../../shared/inboxly";
import { FIELD_NAME } from "../../shared/openapi";
import { Badge, Button, Card, Chips, Code, ErrorBox, Field, Modal, Notice, PageHead, Spinner, Tabs, useToast } from "../components/ui";
import { useWorkspace } from "../components/Shell";
import { api, errText, useApi, type PrimitiveDetail, type Version } from "../lib/api";
import { ago, fmtTime, reasonText } from "../lib/format";
import { Link, navigate, useLocation } from "../lib/router";

const ACTION = /^[a-z][a-z0-9_]{0,39}$/;
const PATH = /^[A-Za-z0-9_]{1,128}(\.[A-Za-z0-9_]{1,128}){0,3}$/;
const SCOPE = /^[a-z][a-z0-9_.:-]{0,63}$/;
const COMMON_ACTIONS = ["read", "create", "update", "delete", "send", "move", "share", "export"];

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

/** Rules written out the way they read in the editor, for review and diffs. */
function normalise(r: ContractRules): ContractRules {
  const out: ContractRules = { allow: { actions: [...r.allow.actions] } };
  if (r.allow.fields) out.allow.fields = [...r.allow.fields];
  if (r.allow.scopes?.length) out.allow.scopes = [...r.allow.scopes];
  if (r.deny?.actions?.length || r.deny?.fields?.length) {
    out.deny = {};
    if (r.deny.actions?.length) out.deny.actions = [...r.deny.actions];
    if (r.deny.fields?.length) out.deny.fields = [...r.deny.fields];
  }
  if (r.redact?.length) out.redact = [...r.redact];
  if (r.rateLimit) out.rateLimit = r.rateLimit;
  return out;
}

export default function Primitive({ pid }: { pid: string }) {
  const { home, base, can } = useWorkspace();
  const { search } = useLocation();
  const { data, error, reload } = useApi<PrimitiveDetail>(`/w/${home.workspace.id}/primitives/${pid}`);
  const [tab, setTab] = useState<"contract" | "versions" | "test">((search.get("tab") as "test") ?? "contract");
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const p = data.primitive;
  const latest = data.versions[0] ?? null;
  return (
    <>
      <p className="crumbs">
        <Link to={`${base}/primitives`}>Primitives</Link> /
      </p>
      <PageHead
        title={<code className="title-code">{p.name}</code>}
        lede={
          <>
            {p.description || <span className="muted">No description.</span>}
            {p.source ? (
              <span className="muted small">
                {" "}
                · from <span className={`method m-${p.source.method}`}>{p.source.method.toUpperCase()}</span> <code>{p.source.path}</code>
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {latest ? <Badge tone="green">Live: v{latest.version}</Badge> : <Badge>Not published</Badge>}
            {data.draft ? <Badge tone="amber">Draft</Badge> : null}
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "contract", label: can("contracts.edit") ? "Contract" : "Published contract" },
          { id: "versions", label: `Versions (${data.versions.length})` },
          ...(can("testbench.use") ? [{ id: "test" as const, label: "Test bench" }] : []),
        ]}
      />
      {tab === "contract" ? <ContractTab detail={data} onChange={reload} /> : null}
      {tab === "versions" ? <VersionsTab versions={data.versions} /> : null}
      {tab === "test" ? <TestBench detail={data} /> : null}
      {can("contracts.edit") && data.versions.length === 0 ? <RemovePrimitive id={p.id} name={p.name} /> : null}
    </>
  );
}

function RemovePrimitive({ id, name }: { id: string; name: string }) {
  const { home, base, reload } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="quiet">
      <div className="row-between">
        <span className="muted small">Never published, so it can be removed.</span>
        <Button
          kind="ghost"
          busy={busy}
          onClick={async () => {
            if (!window.confirm(`Remove ${name} and its draft?`)) return;
            setBusy(true);
            try {
              await api(`/w/${home.workspace.id}/primitives/${id}`, { method: "DELETE" });
              await reload();
              navigate(`${base}/primitives`);
            } catch (e) {
              setError(errText(e));
              setBusy(false);
            }
          }}
        >
          Remove primitive
        </Button>
      </div>
      {error ? <Notice tone="red">{error}</Notice> : null}
    </Card>
  );
}

// ---------------------------------------------------------------- contract editor

function RulesView({ rules }: { rules: ContractRules }) {
  const r = normalise(rules);
  const row = (label: string, items: string[] | undefined, empty: string) => (
    <div className="rule-row">
      <dt>{label}</dt>
      <dd>{items && items.length ? items.map((i) => <code key={i} className="pill">{i}</code>) : <span className="muted">{empty}</span>}</dd>
    </div>
  );
  return (
    <dl className="rules">
      {row("Allowed actions", r.allow.actions, "none")}
      {row("Allowed fields", r.allow.fields, "any field")}
      {row("Denied actions", r.deny?.actions, "none")}
      {row("Denied fields", r.deny?.fields, "none")}
      {row("Redacted paths", r.redact, "none")}
      {row("Required scopes", r.allow.scopes, "none")}
      <div className="rule-row">
        <dt>Rate limit</dt>
        <dd>{r.rateLimit ? `${r.rateLimit} calls per end user per minute (enforced from release 2)` : <span className="muted">none</span>}</dd>
      </div>
    </dl>
  );
}

function ContractTab({ detail, onChange }: { detail: PrimitiveDetail; onChange: () => Promise<void> }) {
  const { home, can, reload: reloadHome } = useWorkspace();
  const toast = useToast();
  const latest = detail.versions[0] ?? null;
  const start = detail.draft?.rules ?? latest?.rules ?? { allow: { actions: [] } };
  const [rules, setRules] = useState<ContractRules>(normalise(start));
  const [limitFields, setLimitFields] = useState(Boolean(start.allow.fields));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    const s = detail.draft?.rules ?? detail.versions[0]?.rules ?? { allow: { actions: [] } };
    setRules(normalise(s));
    setLimitFields(Boolean(s.allow.fields));
  }, [detail]);

  if (!can("contracts.edit")) {
    return latest ? (
      <Card title={`Version ${latest.version}`} actions={<span className="muted small">published {ago(latest.publishedAt)} by {latest.publishedBy}</span>}>
        <RulesView rules={latest.rules} />
      </Card>
    ) : (
      <Card>
        <p className="muted">This primitive has no published contract yet, so the gateway denies every call to it.</p>
      </Card>
    );
  }

  const current = normalise({ ...rules, allow: { ...rules.allow, ...(limitFields ? { fields: rules.allow.fields ?? [] } : { fields: undefined }) } });
  if (!limitFields) delete current.allow.fields;
  const base = normalise(detail.draft?.rules ?? latest?.rules ?? { allow: { actions: [] } });
  const dirty = pretty(current) !== pretty(base);
  const draftDiffers = latest ? pretty(current) !== pretty(normalise(latest.rules)) : true;
  const fieldSuggestions = detail.primitive.source?.responseFields ?? [];
  const set = (fn: (r: ContractRules) => void) => {
    const next = structuredClone(rules);
    fn(next);
    setRules(next);
  };

  const save = async (): Promise<boolean> => {
    setBusy("save");
    setError(null);
    try {
      await api(`/w/${home.workspace.id}/primitives/${detail.primitive.id}/draft`, { method: "PUT", body: { rules: current } });
      await onChange();
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const publish = async () => {
    setBusy("publish");
    setError(null);
    try {
      if (dirty || !detail.draft) {
        await api(`/w/${home.workspace.id}/primitives/${detail.primitive.id}/draft`, { method: "PUT", body: { rules: current } });
      }
      const r = await api<{ version: number }>(`/w/${home.workspace.id}/primitives/${detail.primitive.id}/publish`, { body: { note } });
      toast(`Published version ${r.version}. The gateway uses it now.`);
      setPublishing(false);
      setNote("");
      await onChange();
      await reloadHome();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card
        title={detail.draft ? "Draft" : latest ? `Editing from version ${latest.version}` : "New contract"}
        actions={detail.draft ? <span className="muted small">saved {ago(detail.draft.updatedAt)} by {detail.draft.updatedBy}</span> : null}
      >
        {!latest ? <Notice tone="amber">Not published yet: the gateway denies every call to this primitive until you publish.</Notice> : null}
        <div className="editor">
          <Field label="Allowed actions" hint="What an agent may do. Anything not listed is denied.">
            <Chips value={rules.allow.actions} onChange={(v) => set((r) => (r.allow.actions = v))} pattern={ACTION} placeholder="read" suggestions={COMMON_ACTIONS} />
          </Field>
          <div className="field">
            <label className="check-row">
              <input type="checkbox" checked={limitFields} onChange={(e) => setLimitFields(e.target.checked)} />
              <span className="field-label">Only allow these fields</span>
            </label>
            {limitFields ? (
              <Chips value={rules.allow.fields ?? []} onChange={(v) => set((r) => (r.allow.fields = v))} pattern={FIELD_NAME} placeholder="id" suggestions={fieldSuggestions} />
            ) : (
              <span className="field-hint">Off: an agent may ask for and receive any field the contract doesn't deny.</span>
            )}
          </div>
          <Field label="Denied fields" hint="Always removed, and asking for one denies the call.">
            <Chips
              value={rules.deny?.fields ?? []}
              onChange={(v) => set((r) => (r.deny = { ...r.deny, fields: v }))}
              pattern={FIELD_NAME}
              placeholder="password"
              suggestions={fieldSuggestions.filter((f) => !(rules.allow.fields ?? []).includes(f))}
            />
          </Field>
          <Field label="Denied actions" hint="Always refused, even if allowed elsewhere.">
            <Chips value={rules.deny?.actions ?? []} onChange={(v) => set((r) => (r.deny = { ...r.deny, actions: v }))} pattern={ACTION} placeholder="delete" suggestions={COMMON_ACTIONS.filter((a) => !rules.allow.actions.includes(a))} />
          </Field>
          <Field label="Redacted paths" hint="Masked as [redacted] before data reaches the agent. Dotted paths reach inside objects, like from.address.">
            <Chips value={rules.redact ?? []} onChange={(v) => set((r) => (r.redact = v))} pattern={PATH} placeholder="from.address" />
          </Field>
          <div className="grid-2">
            <Field label="Required scopes" hint="The calling key must hold all of them.">
              <Chips value={rules.allow.scopes ?? []} onChange={(v) => set((r) => (r.allow.scopes = v))} pattern={SCOPE} placeholder="email:read" />
            </Field>
            <Field label="Rate limit per end user (calls a minute)" hint="Saved now; the gateway enforces it from release 2.">
              <input
                type="number"
                min={1}
                max={100000}
                value={rules.rateLimit ?? ""}
                onChange={(e) => set((r) => (e.target.value ? (r.rateLimit = Math.max(1, Math.round(Number(e.target.value)))) : delete r.rateLimit))}
              />
            </Field>
          </div>
        </div>
        {error ? <Notice tone="red">{error}</Notice> : null}
        <div className="actions-row">
          <Button kind="primary" disabled={!draftDiffers && !dirty} onClick={() => setPublishing(true)}>
            Publish…
          </Button>
          <Button busy={busy === "save"} disabled={!dirty} onClick={save}>
            Save draft
          </Button>
          {detail.draft ? (
            <Button
              kind="ghost"
              busy={busy === "discard"}
              onClick={async () => {
                setBusy("discard");
                try {
                  await api(`/w/${home.workspace.id}/primitives/${detail.primitive.id}/draft`, { method: "DELETE" });
                  await onChange();
                } catch (e) {
                  setError(errText(e));
                } finally {
                  setBusy(null);
                }
              }}
            >
              Discard draft
            </Button>
          ) : null}
          {!draftDiffers && !dirty ? <span className="muted small">Same as the live version.</span> : null}
        </div>
      </Card>
      {publishing ? (
        <Modal
          title={`Publish version ${(latest?.version ?? 0) + 1}`}
          onClose={() => setPublishing(false)}
          footer={
            <>
              <Button onClick={() => setPublishing(false)}>Cancel</Button>
              <Button kind="primary" busy={busy === "publish"} disabled={!note.trim()} onClick={publish}>
                Publish
              </Button>
            </>
          }
        >
          <p className="muted">Published versions can never be changed. The gateway uses this one for every call from now on.</p>
          {latest ? <Diff a={normalise(latest.rules)} b={current} labelA={`v${latest.version}`} labelB="this version" /> : <RulesView rules={current} />}
          <Field label="Why are you publishing it?" hint="Kept with the version and in the activity log.">
            <input value={note} maxLength={500} autoFocus onChange={(e) => setNote(e.target.value)} placeholder="Allow reading subjects; redact sender addresses" />
          </Field>
          {error ? <Notice tone="red">{error}</Notice> : null}
        </Modal>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- versions

function lineDiff(a: string[], b: string[]): Array<{ t: " " | "-" | "+"; s: string }> {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Array<{ t: " " | "-" | "+"; s: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ t: " ", s: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ t: "-", s: a[i++]! });
    else out.push({ t: "+", s: b[j++]! });
  }
  while (i < n) out.push({ t: "-", s: a[i++]! });
  while (j < m) out.push({ t: "+", s: b[j++]! });
  return out;
}

function Diff({ a, b, labelA, labelB }: { a: ContractRules; b: ContractRules; labelA: string; labelB: string }) {
  const lines = lineDiff(pretty(normalise(a)).split("\n"), pretty(normalise(b)).split("\n"));
  const changed = lines.some((l) => l.t !== " ");
  return (
    <div className="diff">
      <div className="diff-head">
        <span className="del">− {labelA}</span> <span className="add">+ {labelB}</span>
      </div>
      {changed ? (
        <pre>
          {lines.map((l, i) => (
            <div key={i} className={l.t === "-" ? "del" : l.t === "+" ? "add" : ""}>
              {l.t} {l.s}
            </div>
          ))}
        </pre>
      ) : (
        <p className="muted small">No differences.</p>
      )}
    </div>
  );
}

function VersionsTab({ versions }: { versions: Version[] }) {
  const [a, setA] = useState(versions[1]?.version ?? versions[0]?.version ?? 0);
  const [b, setB] = useState(versions[0]?.version ?? 0);
  if (versions.length === 0) return <Card><p className="muted">Nothing published yet.</p></Card>;
  const va = versions.find((v) => v.version === a);
  const vb = versions.find((v) => v.version === b);
  return (
    <>
      <Card>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Version</th>
                <th>Published</th>
                <th>By</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v, i) => (
                <tr key={v.version}>
                  <td className="nowrap">
                    v{v.version} {i === 0 ? <Badge tone="green">Live</Badge> : null}
                  </td>
                  <td className="nowrap">{fmtTime(v.publishedAt)}</td>
                  <td>{v.publishedBy}</td>
                  <td>{v.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Published versions can't be edited. Every audit entry records the version it ran under.</p>
      </Card>
      {versions.length > 1 ? (
        <Card title="Compare versions">
          <div className="actions-row">
            <select value={a} onChange={(e) => setA(Number(e.target.value))} aria-label="From version">
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                </option>
              ))}
            </select>
            <span>→</span>
            <select value={b} onChange={(e) => setB(Number(e.target.value))} aria-label="To version">
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                </option>
              ))}
            </select>
          </div>
          {va && vb ? <Diff a={va.rules} b={vb.rules} labelA={`v${va.version}`} labelB={`v${vb.version}`} /> : null}
        </Card>
      ) : (
        <Card title={`Version ${versions[0]!.version}`}>
          <RulesView rules={versions[0]!.rules} />
        </Card>
      )}
    </>
  );
}

// ---------------------------------------------------------------- test bench

function exampleData(detail: PrimitiveDetail): unknown {
  const fields = detail.primitive.source?.responseFields ?? [];
  if (detail.primitive.name.startsWith("email.")) return sampleDataFor(detail.primitive.name);
  if (!fields.length) return sampleDataFor(detail.primitive.name);
  return Object.fromEntries(fields.map((f) => [f, f === "id" ? "example_1" : `example ${f}`]));
}

interface Result {
  via: "gateway" | "draft";
  decision: string;
  reason: string;
  detail?: string;
  version?: number | null;
  data?: unknown;
  status?: number;
  ms?: number;
  requestId?: string;
}

function TestBench({ detail }: { detail: PrimitiveDetail }) {
  const { home, base, can } = useWorkspace();
  const latest = detail.versions[0] ?? null;
  const canDraft = can("contracts.edit") && detail.draft !== null;
  const [mode, setMode] = useState<"gateway" | "draft">(latest ? "gateway" : canDraft ? "draft" : "gateway");
  const rulesFor = mode === "draft" ? detail.draft?.rules : latest?.rules;
  const actions = useMemo(() => {
    const set = new Set<string>([...(rulesFor?.allow.actions ?? []), ...(rulesFor?.deny?.actions ?? []), "read", "update", "delete"]);
    return [...set];
  }, [rulesFor]);
  const [action, setAction] = useState(actions[0] ?? "read");
  const [fields, setFields] = useState<string[]>([]);
  const [dataText, setDataText] = useState(() => pretty(exampleData(detail)));
  const [sendData, setSendData] = useState(true);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    let data: unknown;
    if (sendData) {
      try {
        data = JSON.parse(dataText);
      } catch {
        setError("The sample data isn't valid JSON.");
        return;
      }
    }
    if (mode === "draft") {
      const rules = detail.draft!.rules;
      const d = evaluate(rules, { action, fields: fields.length ? fields : undefined, scopes: ["gateway:check", "contracts:read", "audit:read"] });
      setResult(
        d.decision === "allowed"
          ? { via: "draft", decision: "allowed", reason: "allowed", data: sendData ? shape(data, d) : undefined }
          : { via: "draft", decision: "denied", reason: d.reason, detail: d.detail },
      );
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ status: number; body: any; ms: number }>(`/w/${home.workspace.id}/test-bench`, {
        body: { primitive: detail.primitive.name, action, fields: fields.length ? fields : undefined, data: sendData ? data : undefined },
      });
      const b = r.body;
      setResult({
        via: "gateway",
        status: r.status,
        ms: r.ms,
        decision: b.decision ?? (r.status === 404 ? "denied" : "error"),
        reason: b.reason ?? (b.decision === "allowed" ? "allowed" : b.error ?? "error"),
        detail: b.detail,
        version: b.contract_version ?? null,
        data: b.data,
        requestId: b.request_id,
      });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bench">
      <Card title="Request">
        <div className="seg" role="radiogroup" aria-label="Test against">
          <button type="button" role="radio" aria-checked={mode === "gateway"} className={mode === "gateway" ? "is-on" : ""} onClick={() => setMode("gateway")} disabled={!latest}>
            Live contract (v{latest?.version ?? "–"}) via the gateway
          </button>
          {canDraft ? (
            <button type="button" role="radio" aria-checked={mode === "draft"} className={mode === "draft" ? "is-on" : ""} onClick={() => setMode("draft")}>
              Draft, in your browser
            </button>
          ) : null}
        </div>
        <p className="muted small">
          {mode === "gateway"
            ? "A real call to the gateway with this workspace's test key. It's audited, with end user console_test_bench."
            : "Checked in your browser with the same rules engine. Nothing is sent or audited."}
        </p>
        {!latest && mode === "gateway" ? <Notice tone="amber">Publish a version first, or test the draft.</Notice> : null}
        <div className="grid-2">
          <Field label="Action">
            <select value={action} onChange={(e) => setAction(e.target.value)}>
              {actions.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </Field>
          <Field label="Fields the agent asks for" hint="Leave empty to ask for everything allowed.">
            <Chips value={fields} onChange={setFields} pattern={FIELD_NAME} placeholder="id" suggestions={detail.primitive.source?.responseFields ?? []} />
          </Field>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={sendData} onChange={(e) => setSendData(e.target.checked)} />
          <span>Include sample data from your app, to see how it's shaped</span>
        </label>
        {sendData ? <textarea className="mono" rows={12} value={dataText} onChange={(e) => setDataText(e.target.value)} aria-label="Sample data (JSON)" /> : null}
        {error ? <Notice tone="red">{error}</Notice> : null}
        <Button kind="primary" busy={busy} disabled={mode === "gateway" && !latest} onClick={run}>
          Run the check
        </Button>
      </Card>
      <Card title="Result" className="result">
        {!result ? (
          <p className="muted">Run a check to see the decision and the data an agent would receive.</p>
        ) : (
          <>
            <div className={`verdict verdict-${result.decision === "allowed" ? "ok" : "no"}`}>
              <strong>{result.decision === "allowed" ? "Allowed" : result.decision === "denied" ? "Denied" : "Error"}</strong>
              <span>
                {result.decision === "allowed" ? "The call may go ahead." : reasonText(result.reason)}
                {result.detail ? <code> {result.detail}</code> : null}
              </span>
            </div>
            <dl className="facts-inline">
              {result.via === "gateway" ? (
                <>
                  <div>
                    <dt>Contract</dt>
                    <dd>{result.version ? `v${result.version}` : "—"}</dd>
                  </div>
                  <div>
                    <dt>Round trip</dt>
                    <dd>{result.ms} ms</dd>
                  </div>
                  <div>
                    <dt>Audited</dt>
                    <dd>
                      <Link to={`${base}/audit`}>Yes, see the log</Link>
                    </dd>
                  </div>
                </>
              ) : (
                <div>
                  <dt>Checked against</dt>
                  <dd>the draft, locally</dd>
                </div>
              )}
            </dl>
            {result.decision === "allowed" && result.data !== undefined ? (
              <>
                <h3 className="sub">What the agent receives</h3>
                <Code>{pretty(result.data)}</Code>
              </>
            ) : result.decision === "allowed" ? (
              <p className="muted small">No data was sent, so there's nothing to shape.</p>
            ) : (
              <p className="muted small">Denied calls return no data to the agent.</p>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
