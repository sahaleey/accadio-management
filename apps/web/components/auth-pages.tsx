"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  LockKeyhole,
  ShieldCheck,
  Check,
  KeyRound,
  ChevronLeft,
} from "lucide-react";
import type { StaffSession } from "@accadio/contracts";
import { safeDestination } from "@accadio/contracts";
import { gpsFix } from "../lib/gps";
import { api, ApiError } from "../lib/api";
import { Brand, PasswordInput, Submit, Notice } from "./ui";

export function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-layout">
      <aside className="brand-panel">
        <Brand />
        <div className="brand-story">
          <span className="eyebrow light">
            <span className="tiny-rule" /> THE PEOPLE BEHIND EVERY ORDER
          </span>
          <h1>
            Care in
            <br />
            every <em>detail.</em>
          </h1>
          <p>
            From the first preparation to the final handover.
            <br className="desktop-break" /> One workspace to bring it all
            together.
          </p>
          <div className="story-rule" />
          <div className="craft-note">
            <span className="craft-icon">
              <ShieldCheck size={23} />
            </span>
            <span>
              Made for your team.
              <small>Thoughtfully connected. Carefully delivered.</small>
            </span>
          </div>
        </div>
        <div className="brand-panel-footer">
          <span>ACCADIO</span>
          <i />
          <span>CAKE MANAGEMENT</span>
        </div>
        <div className="brand-orbit orbit-one" />
        <div className="brand-orbit orbit-two" />
        <svg
          className="brand-botanical"
          viewBox="0 0 300 280"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M145 270C150 180 195 100 258 28M150 236C105 239 68 214 63 173c41-3 76 19 87 63Zm14-47c-31-21-45-55-29-87 32 16 42 51 29 87Zm26-50c-6-40 15-72 51-78 7 37-16 66-51 78Zm-37 92c27-38 65-49 100-31-18 34-58 45-100 31Zm29-67c27-23 61-21 81 2-25 24-56 23-81-2Z"
            stroke="currentColor"
            strokeWidth="1.1"
          />
        </svg>
      </aside>
      <div className="auth-side">
        <header className="auth-top">
          <span className="workspace-label">
            <span /> Staff workspace
          </span>
          <Link href="/help">Need help?</Link>
        </header>
        <main id="main" className="auth-main">
          {children}
        </main>
        <footer className="auth-footer">
          <span>© {new Date().getFullYear()} ACCADIO</span>
          <span>
            <LockKeyhole size={13} /> Private staff access
          </span>
        </footer>
      </div>
    </div>
  );
}
export function Login({
  onSignIn,
}: {
  onSignIn: (user: StaffSession) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [expired, setExpired] = useState(false),
    [changed, setChanged] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    setExpired(query.has("expired"));
    setChanged(query.has("password-updated"));
  }, []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const credentials = {
        username: form.get("username"),
        password: form.get("password"),
      };
      let user: StaffSession;
      try {
        user = await api<StaffSession>("/auth/sign-in", "POST", credentials);
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== "GPS_REQUIRED") throw e;
        const location = await gpsFix();
        user = await api<StaffSession>("/auth/sign-in", "POST", {
          ...credentials,
          location,
        });
      }
      onSignIn(user);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      <div className="auth-card">
        <span className="auth-icon">
          <LockKeyhole size={24} strokeWidth={1.5} />
        </span>
        <p className="eyebrow">YOUR WORKSPACE AWAITS</p>
        <h2>Welcome back.</h2>
        <p className="auth-intro">
          Sign in to continue to your ACCADIO workspace.
        </p>
        <Notice
          message={
            expired
              ? "Your session has ended. Sign in to continue."
              : changed
                ? "Your password is ready. Sign in to your account."
                : ""
          }
          success={changed}
        />
        <form className="auth-form" onSubmit={submit}>
          <label className="field">
            <span>Employee username</span>
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Enter your username"
              maxLength={64}
              required
            />
          </label>
          <PasswordInput required />
          <div className="recovery-row">
            <Link href="/help">Having trouble signing in?</Link>
          </div>
          <Notice message={error} />
          <Submit busy={busy}>Sign in to workspace</Submit>
        </form>
        <div className="auth-guidance">
          <ShieldCheck size={17} />
          <p>
            Your individual account connects you to your ACCADIO role. Contact
            an Admin for access.
          </p>
        </div>
      </div>
    </AuthLayout>
  );
}
export function Help() {
  return (
    <AuthLayout>
      <div className="auth-card">
        <span className="auth-icon">
          <KeyRound size={24} />
        </span>
        <p className="eyebrow">WE’LL HELP YOU GET BACK IN</p>
        <h2>Access, made simple.</h2>
        <p className="auth-intro">
          Your Admin manages employee accounts and access.
        </p>
        <div className="help-steps">
          <div>
            <Check size={18} />
            <p>
              <strong>Forgot your password?</strong>Ask an Admin to verify your
              identity and create a password reset link.
            </p>
          </div>
          <div>
            <Check size={18} />
            <p>
              <strong>Joining the team?</strong>Your Admin will create your
              username and share a secure setup link.
            </p>
          </div>
          <div>
            <Check size={18} />
            <p>
              <strong>Need workspace access?</strong>Your Admin can review your
              account and role.
            </p>
          </div>
        </div>
        <Link className="button secondary full" href="/login">
          <ChevronLeft size={17} /> Back to sign in
        </Link>
        <p className="subtle auth-help-note">
          Setup and reset links are single-use and expire after 30 minutes.
        </p>
      </div>
    </AuthLayout>
  );
}
export function TokenPage({
  purpose,
  signedIn,
  onSignOut,
}: {
  purpose: "setup" | "reset";
  signedIn: boolean;
  onSignOut: () => Promise<void>;
}) {
  const router = useRouter();
  const [token, setToken] = useState(""),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    setToken(new URLSearchParams(location.hash.slice(1)).get("token") || "");
    setReady(true);
    history.replaceState(null, "", location.pathname);
  }, []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const data = new FormData(event.currentTarget);
    if (data.get("password") !== data.get("confirm")) {
      setError("The passphrases do not match.");
      return;
    }
    setBusy(true);
    try {
      await api("/auth/password/" + purpose, "POST", {
        token,
        password: data.get("password"),
      });
      router.replace("/login?password-updated=1");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      <div className="auth-card">
        <span className="auth-icon">
          <KeyRound size={24} />
        </span>
        <p className="eyebrow">
          {purpose === "setup" ? "YOUR FIRST STEP" : "A FRESH START"}
        </p>
        <h2>
          {purpose === "setup" ? "Make it yours." : "Reset your password."}
        </h2>
        <p className="auth-intro">
          Choose a private passphrase with 15–128 characters. Spaces and
          password managers are welcome.
        </p>
        {signedIn ? (
          <>
            <Notice message={error} />
            <Notice message="Sign out of the current account before setting up or resetting another account." />
            <button
              className="button primary full"
              onClick={() => {
                void onSignOut().catch((e) => setError((e as Error).message));
              }}
            >
              Sign out to continue
            </button>
          </>
        ) : ready && !token ? (
          <>
            <Notice message="This link is incomplete. Ask an Admin for a new setup or reset link." />
            <Link href="/login">Back to sign in</Link>
          </>
        ) : (
          <form className="auth-form" onSubmit={submit}>
            <PasswordInput
              label="New passphrase"
              name="password"
              autoComplete="new-password"
              minLength={15}
              required
            />
            <PasswordInput
              label="Confirm passphrase"
              name="confirm"
              autoComplete="new-password"
              minLength={15}
              required
            />
            <Notice message={error} />
            <Submit busy={busy}>
              {purpose === "setup" ? "Set up my account" : "Save new password"}
            </Submit>
          </form>
        )}
      </div>
    </AuthLayout>
  );
}
