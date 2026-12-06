import { useState } from "react";
import { INVITE_ROLES, ROLES, ROLE_HELP, ROLE_LABELS, type Role } from "../../shared/roles";
import { Badge, Button, Card, CopyButton, ErrorBox, Field, Notice, PageHead, Spinner, useToast } from "../components/ui";
import { NeonProject } from "./Home";
import { useWorkspace } from "../components/Shell";
import { api, errText, useApi } from "../lib/api";
import { ago, fmtDate } from "../lib/format";
import { navigate } from "../lib/router";
import { useSession } from "../lib/session";

interface MembersData {
  members: Array<{ userId: string; name: string; email: string; avatarUrl: string | null; role: Role; joinedAt: string; you: boolean }>;
  invites: Array<{ id: string; role: Role; createdAt: string; expiresAt: string; createdBy: string }>;
}

export function Members() {
  const { home, can } = useWorkspace();
  const toast = useToast();
  const wid = home.workspace.id;
  const { data, error, reload } = useApi<MembersData>(`/w/${wid}/members`);
  const [role, setRole] = useState<string>("developer");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const act = async (id: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id);
    setErr(null);
    try {
      await fn();
      toast(done);
      await reload();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <PageHead title="Members" lede="Who can use this workspace, and what each role can do." />
      {err ? <Notice tone="red">{err}</Notice> : null}
      <Card>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th className="hide-sm">Joined</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => (
                <tr key={m.userId}>
                  <td>
                    <strong>{m.name}</strong> {m.you ? <Badge>You</Badge> : null}
                    <div className="muted small">{m.email}</div>
                  </td>
                  <td>
                    <select
                      value={m.role}
                      aria-label={`Role for ${m.name}`}
                      disabled={busy === m.userId || ((m.role === "owner") && !can("owners.manage"))}
                      onChange={(e) => act(m.userId, () => api(`/w/${wid}/members/${m.userId}`, { method: "PATCH", body: { role: e.target.value } }), `${m.name} is now ${ROLE_LABELS[e.target.value as Role].toLowerCase()}.`)}
                    >
                      {ROLES.filter((r) => r !== "owner" || can("owners.manage") || m.role === "owner").map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="hide-sm small">{fmtDate(m.joinedAt)}</td>
                  <td className="right">
                    {!m.you && (m.role !== "owner" || can("owners.manage")) ? (
                      <Button
                        kind="ghost"
                        busy={busy === `rm-${m.userId}`}
                        onClick={() => {
                          if (window.confirm(`Remove ${m.name} from ${home.workspace.name}?`)) {
                            void act(`rm-${m.userId}`, () => api(`/w/${wid}/members/${m.userId}`, { method: "DELETE" }), `Removed ${m.name}.`);
                          }
                        }}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {home.workspace.isSample ? (
        <Notice>The sample is yours alone. Create your own workspace to invite your team.</Notice>
      ) : (
        <Card title="Invite someone">
          <p className="muted small">Invites are single-use links that last 7 days. Neuvex doesn't send email: copy the link and send it yourself. The person signs in with Google or GitHub to accept.</p>
          <div className="actions-row">
            <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role for the invite">
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            <Button
              kind="primary"
              busy={busy === "invite"}
              onClick={async () => {
                setBusy("invite");
                setErr(null);
                try {
                  const r = await api<{ link: string }>(`/w/${wid}/invites`, { body: { role } });
                  setLink(r.link);
                  await reload();
                } catch (e) {
                  setErr(errText(e));
                } finally {
                  setBusy(null);
                }
              }}
            >
              Create invite link
            </Button>
          </div>
          <p className="muted small">{ROLE_HELP[role as Role]}</p>
          {link ? (
            <div className="key-reveal">
              <code>{link}</code>
              <CopyButton text={link} />
            </div>
          ) : null}
          {data.invites.length ? (
            <>
              <h3 className="sub">Open invites</h3>
              <ul className="plain-list">
                {data.invites.map((i) => (
                  <li key={i.id} className="row-between">
                    <span>
                      {ROLE_LABELS[i.role]} · created by {i.createdBy} {ago(i.createdAt)} · expires {fmtDate(i.expiresAt)}
                    </span>
                    <Button kind="ghost" busy={busy === i.id} onClick={() => act(i.id, () => api(`/w/${wid}/invites/${i.id}`, { method: "DELETE" }), "Invite revoked.")}>
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </Card>
      )}
      <Card title="Roles">
        <dl className="rules">
          {ROLES.map((r) => (
            <div className="rule-row" key={r}>
              <dt>{ROLE_LABELS[r]}</dt>
              <dd>{ROLE_HELP[r]}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </>
  );
}

export function Settings() {
  const { home, can, reload } = useWorkspace();
  const { refresh, me } = useSession();
  const ws = home.workspace;
  const toast = useToast();
  const [name, setName] = useState(ws.name);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const user = me?.user;
  return (
    <>
      <PageHead title="Settings" lede={`Workspace ${ws.slug}, created ${fmtDate(ws.createdAt)}.`} />
      {err ? <Notice tone="red">{err}</Notice> : null}
      <Card title="Name">
        {can("settings.edit") ? (
          <div className="actions-row">
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label="Workspace name" />
            <Button
              busy={busy === "name"}
              disabled={!name.trim() || name.trim() === ws.name}
              onClick={async () => {
                setBusy("name");
                setErr(null);
                try {
                  await api(`/w/${ws.id}`, { method: "PATCH", body: { name } });
                  await reload();
                  await refresh();
                  toast("Renamed.");
                } catch (e) {
                  setErr(errText(e));
                } finally {
                  setBusy(null);
                }
              }}
            >
              Save
            </Button>
          </div>
        ) : (
          <p>{ws.name}</p>
        )}
        <p className="muted small">
          Short name <code>{ws.slug}</code> and region can't be changed.
        </p>
      </Card>
      <NeonProject />
      {!can("workspace.delete") && user ? (
        <Card title="Leave this workspace">
          <Button
            busy={busy === "leave"}
            onClick={async () => {
              if (!window.confirm(`Leave ${ws.name}? You'll need a new invite to come back.`)) return;
              setBusy("leave");
              try {
                await api(`/w/${ws.id}/members/${user.id}`, { method: "DELETE" });
                await refresh();
                navigate("/", { replace: true });
              } catch (e) {
                setErr(errText(e));
                setBusy(null);
              }
            }}
          >
            Leave workspace
          </Button>
        </Card>
      ) : null}
      {can("workspace.delete") ? (
        <Card title="Delete workspace" className="danger-zone">
          <p className="muted">
            Deletes its primitives, contracts, keys, members and invites{ws.neonProjectId ? `, and its Neon project nvx-${ws.slug}` : ""}. Keys stop working at once. This can't be undone.
            {ws.isSample ? " You can add the sample again afterwards; it starts fresh." : ""}
          </p>
          <Field label={`Type ${ws.slug} to confirm`}>
            <input className="mono" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <Button
            kind="danger"
            busy={busy === "delete"}
            disabled={confirm !== ws.slug}
            onClick={async () => {
              setBusy("delete");
              setErr(null);
              try {
                await api(`/w/${ws.id}`, { method: "DELETE", body: { confirm } });
                await refresh();
                navigate("/", { replace: true });
              } catch (e) {
                setErr(errText(e));
                setBusy(null);
              }
            }}
          >
            Delete workspace
          </Button>
        </Card>
      ) : null}
    </>
  );
}

export function Soon({ what }: { what: "molds" | "agents" }) {
  return (
    <>
      <PageHead title={what === "molds" ? "Molds" : "Agents"} lede="Coming soon." />
      <Card>
        {what === "molds" ? (
          <p>
            Molds are the custom screens and workflows your users' coding agents build on your primitives. Release 2 adds the molds inbox, review, publish and rollback, with each mold
            running in its own sandbox.
          </p>
        ) : (
          <p>
            Release 3 lets coding agents like Claude Code and Cursor connect to your workspace through an MCP server and the <code>npx neuvex</code> CLI, each session on its own Neon branch.
          </p>
        )}
        <p>
          Until then, try the agent side in the <a href="https://neuvex-playground.neuvex.workers.dev">Neuvex Playground</a>.
        </p>
      </Card>
    </>
  );
}
