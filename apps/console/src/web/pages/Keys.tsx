import { useState } from "react";
import { Badge, Button, Card, Code, CopyButton, ErrorBox, Field, Modal, Notice, PageHead, Spinner, Tabs, useToast } from "../components/ui";
import { useWorkspace } from "../components/Shell";
import { api, errText, useApi, type Key, type PrimitiveSummary } from "../lib/api";
import { ago, fmtDate } from "../lib/format";

const SCOPE_HELP: Record<string, string> = {
  "gateway:check": "Ask the gateway to check calls (POST /v1/check)",
  "contracts:read": "Read published contracts (GET /v1/contracts)",
  "audit:read": "Read the audit summary (GET /v1/audit/summary)",
};

export default function Keys() {
  const { home, reload: reloadHome } = useWorkspace();
  const toast = useToast();
  const wid = home.workspace.id;
  const { data, error, reload } = useApi<{ keys: Key[]; scopes: string[] }>(`/w/${wid}/keys`);
  const prims = useApi<{ primitives: PrimitiveSummary[] }>(`/w/${wid}/primitives`);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("Backend");
  const [scopes, setScopes] = useState<string[]>(["gateway:check"]);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [shown, setShown] = useState<{ key: string; name: string } | null>(null);

  const create = async () => {
    setBusy("create");
    setErr(null);
    const extra = custom
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const r = await api<{ key: string }>(`/w/${wid}/keys`, { body: { name, scopes: [...scopes, ...extra] } });
      setShown({ key: r.key, name });
      setCreating(false);
      setCustom("");
      await reload();
      await reloadHome();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const live = data?.keys.filter((k) => k.kind === "user" && !k.revokedAt) ?? [];
  const firstPrimitive = prims.data?.primitives.find((p) => p.version) ?? prims.data?.primitives[0];

  return (
    <>
      <PageHead
        title="API keys"
        lede="Your backend uses a key to ask the gateway before it lets an agent's call through. Neuvex stores only a hash: the full key is shown once."
        actions={
          <Button kind="primary" onClick={() => setCreating(true)}>
            Create key
          </Button>
        }
      />
      {error ? <ErrorBox error={error} onRetry={reload} /> : null}
      {!data && !error ? <Spinner /> : null}
      {data ? (
        <Card>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Key</th>
                  <th className="hide-sm">Scopes</th>
                  <th className="hide-sm">Created</th>
                  <th className="hide-sm">Last used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.keys.map((k) => (
                  <tr key={k.id} className={k.revokedAt ? "is-off" : ""}>
                    <td>
                      {k.name} {k.kind === "test_bench" ? <Badge>Console</Badge> : null}
                      {k.revokedAt ? <Badge tone="red">Revoked</Badge> : null}
                    </td>
                    <td>
                      <code>{k.prefix}…</code>
                    </td>
                    <td className="hide-sm small">{k.scopes.join(", ")}</td>
                    <td className="hide-sm small nowrap">
                      {fmtDate(k.createdAt)} · {k.creator}
                    </td>
                    <td className="hide-sm small nowrap">{ago(k.lastUsedAt)}</td>
                    <td className="right">
                      {k.kind === "user" && !k.revokedAt ? (
                        <Button
                          kind="ghost"
                          busy={busy === k.id}
                          onClick={async () => {
                            if (!window.confirm(`Revoke ${k.name} (${k.prefix}…)? Calls with it fail from the next request.`)) return;
                            setBusy(k.id);
                            try {
                              await api(`/w/${wid}/keys/${k.id}/revoke`, { body: {} });
                              toast(`Revoked ${k.name}.`);
                              await reload();
                            } catch (e) {
                              toast(errText(e), "red");
                            } finally {
                              setBusy(null);
                            }
                          }}
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">The Console key powers the test bench. It can't be revoked here and never leaves Neuvex.</p>
        </Card>
      ) : null}
      <QuickStart gatewayUrl={home.gatewayUrl} primitive={firstPrimitive} keyHint={shown?.key ?? (live[0] ? `${live[0].prefix}…` : "nvx_live_…")} />
      {creating ? (
        <Modal
          title="Create an API key"
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button onClick={() => setCreating(false)}>Cancel</Button>
              <Button kind="primary" busy={busy === "create"} disabled={!name.trim() || (scopes.length === 0 && !custom.trim())} onClick={create}>
                Create key
              </Button>
            </>
          }
        >
          <Field label="Name" hint="Where it's used, so you can tell keys apart.">
            <input value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
          </Field>
          <fieldset className="field">
            <legend className="field-label">Scopes</legend>
            {(data?.scopes ?? Object.keys(SCOPE_HELP)).map((s) => (
              <label key={s} className="check-row">
                <input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} />
                <span>
                  <code>{s}</code> <span className="muted small">{SCOPE_HELP[s]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <Field label="Your own scopes (optional)" hint="Separate with commas. Contracts can require them, like email:read.">
            <input className="mono" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="email:read" />
          </Field>
          {err ? <Notice tone="red">{err}</Notice> : null}
        </Modal>
      ) : null}
      {shown ? (
        <Modal
          title={`Your new key: ${shown.name}`}
          onClose={() => setShown(null)}
          footer={
            <Button kind="primary" onClick={() => setShown(null)}>
              I've saved it
            </Button>
          }
        >
          <Notice tone="amber">Copy it now. Neuvex keeps only a hash, so it can't show this key again.</Notice>
          <div className="key-reveal">
            <code>{shown.key}</code>
            <CopyButton text={shown.key} />
          </div>
          <p className="muted small">Keep it on your server, for example as an environment variable. Never put it in browser or mobile app code.</p>
        </Modal>
      ) : null}
    </>
  );
}

function QuickStart({ gatewayUrl, primitive, keyHint }: { gatewayUrl: string; primitive?: PrimitiveSummary; keyHint: string }) {
  const [lang, setLang] = useState<"curl" | "ts">("curl");
  const name = primitive?.name ?? "email.list_messages";
  const action = primitive?.rules?.allow.actions[0] ?? "read";
  const fields = primitive?.rules?.allow.fields?.slice(0, 3);
  const body = {
    primitive: name,
    action,
    ...(fields?.length ? { fields } : {}),
    end_user_ref: "user_42",
    data: [{ id: "example_1" }],
  };
  const curl = `curl -s ${gatewayUrl}/v1/check \\
  -H "authorization: Bearer $NEUVEX_KEY" \\
  -H "content-type: application/json" \\
  -d '${JSON.stringify(body)}'`;
  const ts = `// Before an agent's call reaches your API, ask Neuvex.
const res = await fetch("${gatewayUrl}/v1/check", {
  method: "POST",
  headers: {
    authorization: \`Bearer \${process.env.NEUVEX_KEY}\`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    primitive: "${name}",
    action: "${action}",
    end_user_ref: user.id,        // your opaque ID, never an email
    data: rowsFromYourDatabase,    // optional: Neuvex returns them shaped
  }),
});
const check = await res.json();
if (check.decision !== "allowed") {
  return refuse(check.reason, check.detail);
}
return check.data; // only the fields the contract allows, redactions applied`;
  return (
    <Card title="Quick start">
      <p className="muted small">
        Set <code>NEUVEX_KEY</code> to your key ({keyHint}). The answer says <code>allowed</code> or <code>denied</code> with a reason, and the call lands in the audit log with the key's prefix.
      </p>
      <Tabs
        value={lang}
        onChange={setLang}
        tabs={[
          { id: "curl", label: "curl" },
          { id: "ts", label: "TypeScript" },
        ]}
      />
      <Code>{lang === "curl" ? curl : ts}</Code>
    </Card>
  );
}
