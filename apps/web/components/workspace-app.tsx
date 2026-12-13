"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
  LayoutDashboard,
  Users,
  ShieldCheck,
  Settings,
  LogOut,
  PanelLeftClose,
  Menu,
  KeyRound,
  Building2,
  Check,
  ChefHat,
  PackageCheck,
  Truck,
  RefreshCw,
  LockKeyhole,
  ClipboardList,
  Bell,
  BarChart3,
  Wallet,
} from "lucide-react";
import {
  roleLabels,
  safeDestination,
  type StaffSession,
  type Role,
} from "@accadio/contracts";
import { api, ApiError } from "../lib/api";
import {
  Brand,
  Modal,
  PasswordInput,
  Submit,
  Notice,
  ActionFeedback,
} from "./ui";
import { AuthLayout, Login, Help, TokenPage } from "./auth-pages";
import { InventoryScreen } from "./inventory-screen";
import { CollectionsScreen } from "./collections-screen";
import { AdminTeam } from "./admin-team";
import { OrdersScreen } from "./orders-screen";
import { RiderShift } from "./rider-shift";
import { FleetMap } from "./fleet-map";
import { RiderScreen } from "./rider-screen";
import { DocumentPage, HandoverPage } from "./documents";
import { Dashboard } from "./dashboard";
import { AlertsScreen, useAlerts } from "./alerts-screen";
import { ReportsScreen } from "./reports-screen";

export function WorkspaceApp() {
  const router = useRouter(),
    path = usePathname();
  const [user, setUser] = useState<StaffSession | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      setError("");
      setUser(await api<StaffSession>("/auth/session"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setUser(null);
      else setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const ended = () => {
      setUser(null);
      if (!["/login", "/setup", "/reset", "/help"].includes(location.pathname))
        router.replace(
          "/login?expired=1&next=" + encodeURIComponent(location.pathname),
        );
    };
    window.addEventListener("accadio:session-ended", ended);
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("accadio:session-ended", ended);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, router]);
  useEffect(() => {
    if (!user) return;
    let last = Date.now();
    const activity = () => {
      if (Date.now() - last < 60000) return;
      last = Date.now();
      void api("/auth/activity", "POST").catch(() => {});
    };
    document.addEventListener("pointerdown", activity);
    document.addEventListener("keydown", activity);
    return () => {
      document.removeEventListener("pointerdown", activity);
      document.removeEventListener("keydown", activity);
    };
  }, [user]);
  useEffect(() => {
    if (loading || error) return;
    if (path === "/") router.replace(user ? user.homePath : "/login");
    else if (user && path === "/login")
      router.replace(
        safeDestination(new URLSearchParams(location.search).get("next"), user),
      );
    else if (!user && !["/login", "/setup", "/reset", "/help"].includes(path))
      router.replace("/login?next=" + encodeURIComponent(path));
  }, [user, loading, error, path, router]);
  async function signOut() {
    await api("/auth/sign-out", "POST");
    setUser(null);
    if (path !== "/setup" && path !== "/reset") router.replace("/login");
  }
  if (loading)
    return (
      <div className="app-loading">
        <Brand />
        <span className="loading-line" />
        <p>Opening your workspace…</p>
      </div>
    );
  if (error)
    return (
      <AuthLayout>
        <div className="auth-card">
          <span className="auth-icon">
            <RefreshCw size={24} />
          </span>
          <h2>Let’s reconnect.</h2>
          <p className="auth-intro">{error}</p>
          <button
            className="button primary full"
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            Try again
          </button>
        </div>
      </AuthLayout>
    );
  if (path === "/setup" || path === "/reset")
    return (
      <TokenPage
        purpose={path.slice(1) as "setup" | "reset"}
        signedIn={!!user}
        onSignOut={signOut}
      />
    );
  if (path === "/help") return <Help />;
  if (!user) {
    if (path !== "/login")
      return (
        <div className="app-loading" role="status">
          Opening sign-in…
        </div>
      );
    return <Login onSignIn={setUser} />;
  }
  const handover = /^\/handover\/([0-9a-f-]{36})$/i.exec(path);
  if (handover) return <HandoverPage id={handover[1]} user={user} />;
  const documentRoute =
    /^\/(owner|admin|packing)\/orders\/([0-9a-f-]{36})\/documents\/(invoice|packing)$/i.exec(
      path,
    );
  if (documentRoute && documentRoute[1] === user.role)
    return (
      <DocumentPage
        id={documentRoute[2]}
        kind={documentRoute[3] as "invoice" | "packing"}
        user={user}
      />
    );
  return <Shell user={user} path={path} signOut={signOut} refresh={refresh} />;
}
function Shell({
  user,
  path,
  signOut,
  refresh,
}: {
  user: StaffSession;
  path: string;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const [menu, setMenu] = useState(false),
    [message, setMessage] = useState(""),
    [reauth, setReauth] = useState(false),
    [reauthError, setReauthError] = useState(""),
    [busy, setBusy] = useState(false);
  const pending = useRef<(() => Promise<void>) | null>(null);
  async function execute(task: () => Promise<void>) {
    setMessage("");
    try {
      await task();
    } catch (e) {
      if (e instanceof ApiError && e.code === "REAUTH_REQUIRED") {
        pending.current = task;
        setReauth(true);
      } else setMessage((e as Error).message);
    }
  }
  const ordersBase = "/" + user.role + "/orders";
  const alerts = useAlerts(user);
  const isAlerts = path === "/" + user.role + "/alerts";
  const orderPart = path.slice(ordersBase.length + 1);
  const isOrders =
    ["owner", "admin", "packing", "production"].includes(user.role) &&
    (path === ordersBase ||
      (path.startsWith(ordersBase + "/") &&
        (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          orderPart,
        ) ||
          (orderPart === "new" && user.role !== "production"))));
  const isFleet =
    ["owner", "admin"].includes(user.role) &&
    path === "/" + user.role + "/fleet";
  const isCollections =
    ["owner", "admin", "rider"].includes(user.role) &&
    path === "/" + user.role + "/collections";
  const isInventory =
    ["owner", "admin", "production"].includes(user.role) &&
    (user.role === "owner" || user.factoryAccess) &&
    path === "/" + user.role + "/inventory";
  const isDashboard = path === "/" + user.role;
  const isReports = path === "/" + user.role + "/reports";
  const isReceivables =
    ["owner", "admin"].includes(user.role) &&
    path === "/" + user.role + "/receivables";
  const isTeam =
    path === "/" + user.role + "/team" &&
    ["owner", "admin"].includes(user.role);
  const allowed =
    isReports ||
    isReceivables ||
    isAlerts ||
    isDashboard ||
    isTeam ||
    isInventory ||
    isCollections ||
    isFleet ||
    (user.role === "rider" &&
      (path === "/rider/deliveries" ||
        /^\/rider\/deliveries\/[0-9a-f-]{36}$/i.test(path))) ||
    isOrders ||
    path === "/account" ||
    path === "/access-pending" ||
    path === "/" + user.role;
  const accessPending = !user.scopes.length && user.role !== "owner";
  const title = isReports
    ? "Reports"
    : isReceivables
      ? "Customer receivables"
      : isAlerts
        ? "Alerts & reminders"
        : isDashboard
          ? "Dashboard"
          : isFleet
            ? "Live fleet"
            : isInventory
              ? "Ingredients & recipes"
              : isCollections
                ? "Collections & cash"
                : isOrders
                  ? user.role === "production"
                    ? "Production orders"
                    : "Orders"
                  : path === "/account"
                    ? "Account & security"
                    : isTeam
                      ? "Team & access"
                      : roleLabels[user.role] + " workspace";
  const RoleIcon = {
    owner: ShieldCheck,
    admin: ShieldCheck,
    packing: PackageCheck,
    production: ChefHat,
    rider: Truck,
  }[user.role];
  return (
    <ActionFeedback.Provider value={message}>
      <div className={"workspace " + (menu ? "menu-open" : "")}>
        <button
          className="sidebar-scrim"
          aria-label="Close navigation"
          onClick={() => setMenu(false)}
        />
        <aside className="sidebar">
          <Brand small />
          <div className="workspace-switch">
            <span className="workspace-switch-icon">
              <RoleIcon size={20} />
            </span>
            <div>
              <strong>{roleLabels[user.role]}</strong>
              <small>
                {["owner", "admin"].includes(user.role)
                  ? user.role === "owner"
                    ? "All branches & factory"
                    : user.factoryAccess
                      ? "ACCADIO Factory"
                      : user.scopes.find((s) => s.kind === "branch")?.branch ||
                        "Branch management"
                  : "ACCADIO team"}
              </small>
            </div>
          </div>
          <span className="nav-label">WORKSPACE</span>
          <nav aria-label="Workspace navigation">
            <Link
              href={user.homePath}
              className={isDashboard ? "nav-link active" : "nav-link"}
              aria-current={isDashboard ? "page" : undefined}
              onClick={() => setMenu(false)}
            >
              <LayoutDashboard size={19} /> Dashboard
              {isDashboard && <span className="active-marker" />}
            </Link>
            <Link
              href={"/" + user.role + "/reports"}
              className={isReports ? "nav-link active" : "nav-link"}
              aria-current={isReports ? 'page' : undefined}
              onClick={() => setMenu(false)}
            >
              <BarChart3 size={19} />
              Reports
            </Link>
            {["owner", "admin"].includes(user.role) && (
              <Link
                href={"/" + user.role + "/receivables"}
                className={isReceivables ? "nav-link active" : "nav-link"}
                aria-current={isReceivables ? 'page' : undefined}
                onClick={() => setMenu(false)}
              >
                <Wallet size={19} />
                Customer receivables
              </Link>
            )}
            {["owner", "admin", "production"].includes(user.role) &&
              (user.role === "owner" || user.factoryAccess) && (
                <Link
                  href={"/" + user.role + "/inventory"}
                  className={isInventory ? "nav-link active" : "nav-link"}
                  onClick={() => setMenu(false)}
                >
                  <ChefHat size={19} /> Ingredients & recipes
                </Link>
              )}
            {["owner", "admin", "rider"].includes(user.role) && (
              <Link
                href={"/" + user.role + "/collections"}
                className={isCollections ? "nav-link active" : "nav-link"}
                onClick={() => setMenu(false)}
              >
                <ClipboardList size={19} /> Collections & cash
              </Link>
            )}
            {["owner", "admin"].includes(user.role) && (
              <Link
                href={"/" + user.role + "/fleet"}
                className={isFleet ? "nav-link active" : "nav-link"}
                aria-current={isFleet ? "page" : undefined}
                onClick={() => setMenu(false)}
              >
                <Truck size={19} />
                Live fleet
              </Link>
            )}
            {["owner", "admin", "packing", "production"].includes(
              user.role,
            ) && (
              <Link
                href={ordersBase}
                className={isOrders ? "nav-link active" : "nav-link"}
                onClick={() => setMenu(false)}
              >
                <ClipboardList size={19} />
                {user.role === "production" ? "Production queue" : "Orders"}
                {isOrders && <span className="active-marker" />}
              </Link>
            )}
            {["owner", "admin"].includes(user.role) && (
              <Link
                href={"/" + user.role + "/team"}
                className={isTeam ? "nav-link active" : "nav-link"}
                aria-current={isTeam ? "page" : undefined}
                onClick={() => setMenu(false)}
              >
                <Users size={19} /> Team & access
                {isTeam && <span className="active-marker" />}
              </Link>
            )}
            {user.role === "rider" && (
              <Link
                href="/rider/deliveries"
                className={
                  path.startsWith("/rider/deliveries")
                    ? "nav-link active"
                    : "nav-link"
                }
                onClick={() => setMenu(false)}
              >
                <Truck size={19} /> My deliveries
              </Link>
            )}
            <Link
              href="/account"
              className={path === "/account" ? "nav-link active" : "nav-link"}
              onClick={() => setMenu(false)}
            >
              <Settings size={19} /> Account & security
            </Link>
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-note">
              <ShieldCheck size={18} />
              <p>
                Individual accounts.
                <br />
                Accountable actions.
              </p>
            </div>
            <div className="sidebar-person">
              <span className="avatar">
                {user.displayName
                  .split(" ")
                  .map((v) => v[0])
                  .slice(0, 2)
                  .join("")}
              </span>
              <span>
                <strong>{user.displayName}</strong>
                <small>{roleLabels[user.role]}</small>
              </span>
              <button
                className="icon-button"
                onClick={() => {
                  void execute(signOut);
                }}
                aria-label="Sign out"
              >
                <LogOut size={18} />
              </button>
            </div>
          </div>
        </aside>
        <div className="workspace-body">
          <header className="workspace-topbar">
            <button
              className="icon-button mobile-toggle"
              aria-label="Open navigation"
              onClick={() => setMenu(true)}
            >
              <Menu size={21} />
            </button>
            <span className="breadcrumb">
              Workspace <span>/</span> <strong>{title}</strong>
            </span>
            <div className="topbar-actions">
              <Link
                href={"/" + user.role + "/alerts"}
                className={"header-alerts" + (isAlerts ? " active" : "")}
                aria-current={isAlerts ? "page" : undefined}
                aria-label={
                  "Alerts & reminders" +
                  (alerts.data?.unread
                    ? `, ${alerts.data.unread} unacknowledged`
                    : "")
                }
                title="Alerts & reminders"
                onClick={() => setMenu(false)}
              >
                <Bell size={20} aria-hidden="true" />
                {alerts.data && alerts.data.unread > 0 && (
                  <span className="alerts-badge" aria-hidden="true">
                    {alerts.data.unread > 99 ? "99+" : alerts.data.unread}
                  </span>
                )}
              </Link>
              <span className="topbar-identity">
                <ShieldCheck size={16} /> {roleLabels[user.role]} access
              </span>
            </div>
          </header>
          <main id="main" className="workspace-main">
            <Notice message={message} />
            {user.role === "rider" && user.scopes.length > 0 && <RiderShift />}
            {!allowed ? (
              <StatusView
                icon={<LockKeyhole size={28} />}
                title="This workspace isn’t yours."
                text="Your account does not have access to this page."
                action={
                  <Link className="button primary" href={user.homePath}>
                    Open my workspace
                  </Link>
                }
              />
            ) : path === "/account" ? (
              <Account user={user} execute={execute} signOut={signOut} />
            ) : isReports || isReceivables ? (
              <ReportsScreen
                key={path}
                user={user}
                receivables={isReceivables}
              />
            ) : isAlerts ? (
              <AlertsScreen state={alerts} />
            ) : isInventory ? (
              <InventoryScreen user={user} execute={execute} />
            ) : isCollections ? (
              <CollectionsScreen user={user} execute={execute} />
            ) : accessPending || path === "/access-pending" ? (
              <StatusView
                icon={<Building2 size={28} />}
                title="Your access is being arranged."
                text="Ask an Admin to check your account permissions."
                action={
                  <button
                    className="button secondary"
                    onClick={() => {
                      void refresh();
                    }}
                  >
                    Check access again
                  </button>
                }
              />
            ) : isFleet ? (
              <FleetMap />
            ) : isOrders ? (
              <OrdersScreen user={user} path={path} />
            ) : isTeam ? (
              <AdminTeam user={user} execute={execute} />
            ) : isDashboard ? (
              <Dashboard user={user} />
            ) : user.role === "rider" ? (
              <RiderScreen path={path} />
            ) : (
              <RoleWorkspace user={user} />
            )}
          </main>
          <footer className="workspace-footer">
            <span>ACCADIO · Cake Management</span>
            <span>Care in every detail.</span>
          </footer>
        </div>
        {reauth && (
          <Modal
            title="Confirm it’s you"
            onClose={() => {
              setReauth(false);
              pending.current = null;
            }}
          >
            <p className="subtle">
              Confirm your password to continue with this protected action.
            </p>
            <form
              className="stack"
              onSubmit={async (e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                setBusy(true);
                setReauthError("");
                try {
                  await api("/auth/reauthenticate", "POST", {
                    password: data.get("password"),
                  });
                  setReauth(false);
                  const task = pending.current;
                  pending.current = null;
                  if (task) await execute(task);
                } catch (error) {
                  setReauthError((error as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <PasswordInput required />
              <Notice message={reauthError} />
              <Submit busy={busy}>Confirm & continue</Submit>
            </form>
          </Modal>
        )}
      </div>
    </ActionFeedback.Provider>
  );
}
function StatusView({
  icon,
  title,
  text,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="status-view">
      <span className="auth-icon">{icon}</span>
      <h1>{title}</h1>
      <p>{text}</p>
      {action}
    </div>
  );
}
function RoleWorkspace({ user }: { user: StaffSession }) {
  const [error, setError] = useState(""),
    [verified, setVerified] = useState(false);
  useEffect(() => {
    api("/workspaces/" + user.role)
      .then(() => setVerified(true))
      .catch((e) => setError(e.message));
  }, [user.role]);
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">
            {roleLabels[user.role].toUpperCase()} WORKSPACE
          </span>
          <h1>Welcome, {user.displayName.split(" ")[0]}.</h1>
          <p>Your account and operating access are ready.</p>
        </div>
      </div>
      <Notice message={error} />
      <div className="workspace-welcome">
        <span className="welcome-emblem">
          <Check size={32} />
        </span>
        <div>
          <span className="eyebrow">
            {verified ? "ACCESS VERIFIED" : "CHECKING ACCESS"}
          </span>
          <h3>A place for your best work.</h3>
          <p>
            {
              (
                {
                  packing:
                    "Open Orders to book, verify Packing, dispatch deliveries, record counter pickups and complete fulfilment.",
                  production:
                    "Open the Production queue to accept orders, manage makers, record batches and release each cake line.",
                  rider:
                    "Your workspace will bring assigned deliveries, handovers and cash settlement together.",
                  owner: "",
                  admin: "",
                } as Record<Role, string>
              )[user.role]
            }
          </p>
          <span className="stage-label">
            {user.role === "production"
              ? "Production acceptance and maker checks are ready."
              : user.role === "packing"
                ? "Booking, Packing, dispatch, handover and fulfilment completion are ready."
                : "Delivery tools are planned for a later milestone."}
          </span>
        </div>
      </div>
    </>
  );
}
function Account({
  user,
  execute,
  signOut,
}: {
  user: StaffSession;
  execute: (task: () => Promise<void>) => Promise<void>;
  signOut: () => Promise<void>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false),
    [localError, setLocalError] = useState("");
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">YOUR ACCOUNT</span>
          <h1>A little peace of mind.</h1>
          <p>Manage your password and signed-in devices.</p>
        </div>
      </div>
      <div className="account-grid">
        <section className="account-card">
          <span className="auth-icon">
            <KeyRound size={22} />
          </span>
          <h3>Change your password</h3>
          <p className="subtle">
            Choose a passphrase of 15–128 characters. All devices will be signed
            out after the change.
          </p>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              setLocalError("");
              if (data.get("newPassword") !== data.get("confirm")) {
                setLocalError("The new passphrases do not match.");
                return;
              }
              setBusy(true);
              try {
                await execute(async () => {
                  await api("/auth/password/change", "POST", {
                    currentPassword: data.get("currentPassword"),
                    newPassword: data.get("newPassword"),
                  });
                  window.dispatchEvent(new Event("accadio:session-ended"));
                  router.replace("/login?password-updated=1");
                });
              } finally {
                setBusy(false);
              }
            }}
          >
            <PasswordInput
              label="Current password"
              name="currentPassword"
              required
            />
            <PasswordInput
              label="New passphrase"
              name="newPassword"
              autoComplete="new-password"
              minLength={15}
              required
            />
            <PasswordInput
              label="Confirm new passphrase"
              name="confirm"
              autoComplete="new-password"
              minLength={15}
              required
            />
            <Notice message={localError} />
            <Submit busy={busy}>Update password</Submit>
          </form>
        </section>
        <div className="stack">
          <section className="account-card">
            <span className="auth-icon">
              <ShieldCheck size={22} />
            </span>
            <h3>Your identity</h3>
            <dl className="account-details">
              <dt>Name</dt>
              <dd>{user.displayName}</dd>
              <dt>Username</dt>
              <dd>@{user.username}</dd>
              <dt>Role</dt>
              <dd>{roleLabels[user.role]}</dd>
              <dt>Operating assignments</dt>
              <dd>{user.scopes.length}</dd>
            </dl>
            <p className="subtle">
              Contact an Admin to update your employee details or access.
            </p>
          </section>
          <section className="account-card">
            <h3>Signed-in devices</h3>
            <p className="subtle">
              Lost access to a shared device? End every active session for your
              account.
            </p>
            <button
              className="button secondary full"
              onClick={() => {
                void execute(async () => {
                  await api("/auth/sign-out-all", "POST");
                  window.dispatchEvent(new Event("accadio:session-ended"));
                });
              }}
            >
              Sign out all devices
            </button>
            <button
              className="text-button"
              onClick={() => {
                void execute(signOut);
              }}
            >
              Sign out this device
            </button>
          </section>
        </div>
      </div>
    </>
  );
}
