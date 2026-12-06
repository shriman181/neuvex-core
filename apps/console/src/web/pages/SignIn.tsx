import { useState } from "react";
import { Button, Field, Notice } from "../components/ui";
import { Logo } from "../components/Shell";
import { api, errText } from "../lib/api";
import { Link, navigate, useLocation } from "../lib/router";
import { useSession } from "../lib/session";

const ERRORS: Record<string, string> = {
  cancelled: "Sign-in was cancelled.",
  sign_in_expired: "That sign-in took too long or was opened in another tab. Please try again.",
  google_rejected: "Google didn't confirm the sign-in. Please try again.",
  github_rejected: "GitHub didn't confirm the sign-in. Please try again.",
  email_unverified: "Your account has no verified email address. Verify one with Google or GitHub, then try again.",
  provider_unreachable: "We couldn't reach the sign-in provider. Please try again.",
  google_not_configured: "Google sign-in isn't switched on yet. Use GitHub, or try again later.",
  github_not_configured: "GitHub sign-in isn't switched on yet. Use Google, or try again later.",
};

function GoogleIcon() {
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden>
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden>
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
      />
    </svg>
  );
}

export default function SignIn() {
  const { search } = useLocation();
  const { me, refresh } = useSession();
  const next = search.get("next") ?? "/";
  const error = search.get("error");
  const providers = me?.providers ?? { google: false, github: false, test: false };
  const [name, setName] = useState("Test Person");
  const [email, setEmail] = useState("test@example.com");
  const [busy, setBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const href = (p: string) => `/api/auth/${p}/start?next=${encodeURIComponent(next)}`;

  return (
    <div className="signin">
      <div className="signin-side">
        <Logo />
        <h1>
          Let your customers' AI agents work with your product, <em>on your terms.</em>
        </h1>
        <ul className="ticks">
          <li>Turn your API into primitives with contracts that are safe by default.</li>
          <li>Check every agent call at the gateway. Fields you mark are cut or redacted.</li>
          <li>Every decision lands in an append-only, hash-chained audit log on Neon.</li>
        </ul>
        <p className="muted small">
          Free during the beta. Want to see it first? Try the <a href="https://neuvex-playground.neuvex.workers.dev">Playground</a>.
        </p>
      </div>
      <div className="signin-card">
        <h2>Sign in to the Console</h2>
        <p className="muted">New here? Signing in creates your account. There's no password to remember.</p>
        {error ? <Notice tone="red">{ERRORS[error] ?? "Sign-in didn't work. Please try again."}</Notice> : null}
        <div className="signin-buttons">
          <a className={`btn btn-provider ${providers.google ? "" : "is-off"}`} href={href("google")} aria-disabled={!providers.google || undefined}>
            <GoogleIcon /> Continue with Google
          </a>
          <a className={`btn btn-provider ${providers.github ? "" : "is-off"}`} href={href("github")} aria-disabled={!providers.github || undefined}>
            <GitHubIcon /> Continue with GitHub
          </a>
        </div>
        {providers.test ? (
          <form
            className="stand-in"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setTestError(null);
              try {
                await api("/auth/test", { body: { name, email } });
                await refresh();
                navigate(next, { replace: true });
              } catch (err) {
                setTestError(errText(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="eyebrow">Local stand-in sign-in · development only</p>
            <Field label="Name">
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Email">
              <input value={email} type="email" onChange={(e) => setEmail(e.target.value)} />
            </Field>
            {testError ? <Notice tone="red">{testError}</Notice> : null}
            <Button kind="primary" type="submit" busy={busy}>
              Sign in as this person
            </Button>
          </form>
        ) : null}
        <p className="fine">
          By signing in you agree to the <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy notice</Link>.
        </p>
      </div>
    </div>
  );
}
