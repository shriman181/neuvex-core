import { Badge, Card, Empty, ErrorBox, PageHead, Spinner } from "../components/ui";
import { useWorkspace } from "../components/Shell";
import { useApi, type PrimitiveSummary } from "../lib/api";
import { ago } from "../lib/format";
import { Link } from "../lib/router";

export default function Primitives() {
  const { home, base, can } = useWorkspace();
  const { data, error, reload } = useApi<{ primitives: PrimitiveSummary[] }>(`/w/${home.workspace.id}/primitives`);
  return (
    <>
      <PageHead
        title="Primitives"
        lede="Each primitive is one capability of your product that an agent can use. Its published contract is what the gateway enforces."
        actions={can("contracts.edit") ? <Link className="btn btn-secondary" to={`${base}/connect`}>Import or add</Link> : null}
      />
      {error ? <ErrorBox error={error} onRetry={reload} /> : null}
      {!data && !error ? <Spinner /> : null}
      {data ? (
        data.primitives.length === 0 ? (
          <Card>
            <Empty title="No primitives yet">
              {can("contracts.edit") ? (
                <>
                  <Link to={`${base}/connect`}>Import your OpenAPI document</Link> or add one by hand.
                </>
              ) : (
                "A developer in this workspace adds them."
              )}
            </Empty>
          </Card>
        ) : (
          <Card>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Primitive</th>
                    <th className="hide-sm">From</th>
                    <th>Contract</th>
                    <th className="hide-sm">Allows</th>
                  </tr>
                </thead>
                <tbody>
                  {data.primitives.map((p) => (
                    <tr key={p.id} className="row-link">
                      <td>
                        <Link to={`${base}/primitives/${p.id}`}>
                          <code>{p.name}</code>
                        </Link>
                        {p.description ? <div className="muted small">{p.description}</div> : null}
                      </td>
                      <td className="hide-sm small">
                        {p.source ? (
                          <>
                            <span className={`method m-${p.source.method}`}>{p.source.method.toUpperCase()}</span> <code>{p.source.path}</code>
                          </>
                        ) : (
                          <span className="muted">Added by hand</span>
                        )}
                      </td>
                      <td className="nowrap">
                        {p.version ? <Badge tone="green">v{p.version}</Badge> : <Badge>Not published</Badge>} {p.hasDraft ? <Badge tone="amber">Draft</Badge> : null}
                        <div className="muted small">{p.publishedAt ? `published ${ago(p.publishedAt)}` : p.draftUpdatedAt ? `draft saved ${ago(p.draftUpdatedAt)}` : ""}</div>
                      </td>
                      <td className="hide-sm small">{p.rules ? p.rules.allow.actions.join(", ") || <span className="muted">nothing</span> : <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : null}
    </>
  );
}
