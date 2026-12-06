import { useState } from "react";
import { INBOXLY_OPENAPI } from "../../shared/inboxly";
import { MAX_DOCUMENT_BYTES, OpenApiError, PRIMITIVE_NAME, actionFor, draftRules, planImport, readOperations, type ImportPlan, type ImportRow } from "../../shared/openapi";
import { Badge, Button, Card, Field, Notice, PageHead, useToast } from "../components/ui";
import { useWorkspace } from "../components/Shell";
import { api, errText } from "../lib/api";
import { navigate } from "../lib/router";

async function parseDocument(text: string): Promise<unknown> {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      throw new OpenApiError("The file looks like JSON but doesn't parse. Check it in a JSON validator.");
    }
  }
  const { parse } = await import("yaml");
  try {
    return parse(trimmed, { maxAliasCount: 200 });
  } catch {
    throw new OpenApiError("The file isn't valid JSON or YAML.");
  }
}

export default function Connect() {
  const { home, base, reload } = useWorkspace();
  const toast = useToast();
  const [source, setSource] = useState("");
  const [filename, setFilename] = useState("");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const key = (r: ImportRow) => `${r.method} ${r.path}`;

  const read = async (text: string, file: string) => {
    setError(null);
    setPlan(null);
    setBusy("read");
    try {
      if (new TextEncoder().encode(text).byteLength > MAX_DOCUMENT_BYTES) throw new OpenApiError("The document is over 1 MB. Import the parts you need.");
      const ops = readOperations(await parseDocument(text));
      const { sources } = await api<{ sources: any[] }>(`/w/${home.workspace.id}/import/sources`);
      const p = planImport(ops, sources);
      setPlan(p);
      setFilename(file);
      setPicked(new Set(p.rows.filter((r) => r.status !== "unchanged").map(key)));
      setNames(Object.fromEntries(p.rows.map((r) => [key(r), r.name])));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!plan) return;
    const rows = plan.rows.filter((r) => picked.has(key(r)));
    const bad = rows.find((r) => r.status === "new" && !PRIMITIVE_NAME.test(names[key(r)] ?? ""));
    if (bad) {
      setError(`"${names[key(bad)]}" isn't a valid name. Use <area>.<operation> in lower case, like email.list_messages.`);
      return;
    }
    setBusy("import");
    setError(null);
    try {
      const r = await api<{ created: number; updated: number }>(`/w/${home.workspace.id}/import`, {
        body: {
          filename,
          operations: rows.map((row) => ({ ...row, name: names[key(row)] ?? row.name, description: row.summary })),
        },
      });
      toast(`Imported: ${r.created} new draft primitive${r.created === 1 ? "" : "s"}${r.updated ? `, ${r.updated} updated` : ""}.`);
      await reload();
      navigate(`${base}/primitives`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHead
        title="Connect your app"
        lede="Import your OpenAPI document. Each operation you tick becomes a primitive with a draft contract that's safe by default. Nothing goes live until someone publishes it."
      />
      <Card title="1. Your OpenAPI document">
        <p className="muted small">OpenAPI 3.0 or 3.1, JSON or YAML, up to 1 MB. It's read in your browser; only the operations you import are sent to Neuvex.</p>
        <div className="actions-row">
          <label className="btn btn-secondary file-btn">
            Upload a file
            <input
              type="file"
              accept=".json,.yaml,.yml,application/json,text/yaml"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const text = await f.text();
                setSource(text);
                await read(text, f.name);
                e.target.value = "";
              }}
            />
          </label>
          <Button
            onClick={() => {
              const text = JSON.stringify(INBOXLY_OPENAPI, null, 2);
              setSource(text);
              void read(text, "inboxly-openapi.json");
            }}
          >
            Use the Inboxly example
          </Button>
          <a
            className="small"
            href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(INBOXLY_OPENAPI, null, 2))}`}
            download="inboxly-openapi.json"
          >
            Download the example
          </a>
        </div>
        <Field label="Or paste it here">
          <textarea className="mono" rows={8} value={source} onChange={(e) => setSource(e.target.value)} placeholder={'openapi: 3.1.0\ninfo:\n  title: My API\npaths:\n  /orders:\n    get: ...'} />
        </Field>
        <Button kind="primary" busy={busy === "read"} disabled={!source.trim()} onClick={() => read(source, filename || "pasted document")}>
          Read operations
        </Button>
        {error ? <Notice tone="red">{error}</Notice> : null}
      </Card>

      {plan ? (
        <Card title="2. Choose what to import" actions={<span className="muted small">{picked.size} ticked</span>}>
          <p className="muted small">
            GET operations start with <code>read</code> allowed. Every other action starts switched off. Fields named like personal data are redacted, and fields named like secrets are denied.
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Tick all"
                      checked={picked.size === plan.rows.length}
                      onChange={(e) => setPicked(e.target.checked ? new Set(plan.rows.map(key)) : new Set())}
                    />
                  </th>
                  <th>Operation</th>
                  <th>Primitive</th>
                  <th className="hide-sm">Draft contract</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {plan.rows.map((r) => {
                  const k = key(r);
                  const rules = draftRules(r);
                  return (
                    <tr key={k}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Import ${k}`}
                          checked={picked.has(k)}
                          onChange={(e) => {
                            const next = new Set(picked);
                            if (e.target.checked) next.add(k);
                            else next.delete(k);
                            setPicked(next);
                          }}
                        />
                      </td>
                      <td>
                        <span className={`method m-${r.method}`}>{r.method.toUpperCase()}</span> <code>{r.path}</code>
                        {r.summary ? <div className="muted small">{r.summary}</div> : null}
                      </td>
                      <td>
                        {r.status === "new" ? (
                          <input className="mono slim" value={names[k] ?? ""} aria-label={`Name for ${k}`} onChange={(e) => setNames({ ...names, [k]: e.target.value.trim() })} />
                        ) : (
                          <code>{r.existing}</code>
                        )}
                      </td>
                      <td className="hide-sm small">
                        {r.status === "new" ? (
                          <>
                            {rules.allow.actions.length ? <Badge tone="green">{rules.allow.actions.join(", ")}</Badge> : <Badge>{actionFor(r.method)} off</Badge>}{" "}
                            {rules.redact?.length ? <span className="muted">redacts {rules.redact.join(", ")}. </span> : null}
                            {rules.deny?.fields?.length ? <span className="muted">denies {rules.deny.fields.join(", ")}.</span> : null}
                          </>
                        ) : (
                          <span className="muted">Contract unchanged</span>
                        )}
                      </td>
                      <td>
                        <Badge tone={r.status === "new" ? "accent" : r.status === "changed" ? "amber" : "neutral"}>{r.status}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {plan.removed.length ? (
            <Notice tone="amber">
              Imported before but missing from this document: {plan.removed.map((r) => `${r.primitive} (${r.method.toUpperCase()} ${r.path})`).join(", ")}. Their primitives and contracts are kept.
            </Notice>
          ) : null}
          {plan.rows.some((r) => r.status === "changed") ? (
            <Notice>Changed operations update the recorded response fields only. A new import never changes a published contract.</Notice>
          ) : null}
          <div className="actions-row">
            <Button kind="primary" busy={busy === "import"} disabled={picked.size === 0} onClick={apply}>
              Import {picked.size} operation{picked.size === 1 ? "" : "s"}
            </Button>
          </div>
        </Card>
      ) : null}
      <ManualPrimitive />
    </>
  );
}

function ManualPrimitive() {
  const { home, base, reload } = useWorkspace();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="Or add a primitive by hand">
      <div className="grid-2">
        <Field label="Name" hint="<area>.<operation> in lower case, like orders.list_orders.">
          <input className="mono" value={name} onChange={(e) => setName(e.target.value.trim())} placeholder="orders.list_orders" />
        </Field>
        <Field label="Description">
          <input value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} placeholder="List a customer's orders, newest first." />
        </Field>
      </div>
      {error ? <Notice tone="red">{error}</Notice> : null}
      <Button
        busy={busy}
        disabled={!name}
        onClick={async () => {
          if (!PRIMITIVE_NAME.test(name)) {
            setError("Use <area>.<operation> in lower case, like orders.list_orders.");
            return;
          }
          setBusy(true);
          setError(null);
          try {
            const r = await api<{ id: string }>(`/w/${home.workspace.id}/primitives`, { body: { name, description } });
            await reload();
            navigate(`${base}/primitives/${r.id}`);
          } catch (e) {
            setError(errText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Add primitive
      </Button>
    </Card>
  );
}
