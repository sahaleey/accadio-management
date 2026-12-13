"use client";
import { useEffect, useState } from "react";
import {
  Plus,
  Search,
  SlidersHorizontal,
  Users,
  Copy,
  Check,
  RefreshCw,
  KeyRound,
  UserRoundCog,
} from "lucide-react";
import {
  roleLabels,
  type Role,
  type StaffMember,
  type StaffSession,
  type AccessCatalog,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Modal, Submit, Notice } from "./ui";
type Execute = (task: () => Promise<void>) => Promise<void>;
export function AdminTeam({
  user,
  execute,
}: {
  user: StaffSession;
  execute: Execute;
}) {
  const [data, setData] = useState<{
      users: StaffMember[];
      total: number;
      page: number;
      pageSize: number;
    } | null>(null),
    [catalog, setCatalog] = useState<AccessCatalog>({ roles: [], scopes: [] }),
    [error, setError] = useState(""),
    [page, setPage] = useState(1),
    [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [version, setVersion] = useState(0),
    [loading, setLoading] = useState(true),
    [create, setCreate] = useState(false),
    [edit, setEdit] = useState<StaffMember | null>(null),
    [link, setLink] = useState(""),
    [copied, setCopied] = useState(false);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    Promise.all([
      api<typeof data>(
        "/admin/users?page=" + page + "&q=" + encodeURIComponent(query),
      ),
      api<AccessCatalog>("/admin/access-catalog"),
    ])
      .then(([next, access]) => {
        if (current) {
          setData(next);
          setCatalog(access);
        }
      })
      .catch((e) => {
        if (current) setError(e.message);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [page, query, version]);
  function refresh() {
    setVersion((value) => value + 1);
  }
  function credentialLink(url: string) {
    setLink(url);
    setCopied(false);
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">PEOPLE & PERMISSIONS</span>
          <h1>
            {user.role === "owner"
              ? "Your branch & factory teams."
              : "Your branch & factory teams."}
          </h1>
          <p>
            {user.role === "owner"
              ? "Manage branch Admins, receiving teams and the ACCADIO factory."
              : "Manage staff assigned to your workplace. Owner manages Admin appointments."}
          </p>
        </div>
        <button className="button primary" onClick={() => setCreate(true)}>
          <Plus size={18} /> Add employee
        </button>
      </div>
      <section className="team-panel">
        <div className="team-toolbar">
          <div className="table-title">
            <Users size={19} />
            <h3>Staff directory</h3>
            {data && <span className="count-badge">{data.total}</span>}
          </div>
          <form
            className="search-form"
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setQuery(search);
            }}
          >
            <Search size={17} />
            <input
              aria-label="Search employees"
              placeholder="Search your team"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button type="submit">Search</button>
          </form>
          <button
            className="icon-button"
            onClick={refresh}
            aria-label="Refresh staff list"
          >
            <RefreshCw size={17} />
          </button>
        </div>
        <Notice message={error} />
        {loading ? (
          <div className="table-loading" role="status">
            Loading your team…
          </div>
        ) : (
          <>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Role</th>
                    <th>Workplace</th>
                    <th>Account</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data?.users.map((member) => (
                    <tr key={member.id}>
                      <td>
                        <div className="employee-cell">
                          <span className={"avatar avatar-" + member.role}>
                            {member.displayName
                              .split(" ")
                              .map((v) => v[0])
                              .slice(0, 2)
                              .join("")}
                          </span>
                          <span>
                            <strong>
                              {member.displayName}
                              {member.id === user.id && (
                                <small className="you-label">You</small>
                              )}
                            </strong>
                            <small>@{member.username}</small>
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="role-pill">
                          {roleLabels[member.role]}
                        </span>
                      </td>
                      <td>
                        {catalog.workplaces?.find(
                          (w) => w.id === member.workplaceId,
                        )?.name || "Owner oversight"}
                      </td>
                      <td>
                        <span className={"status-pill status-" + member.status}>
                          {member.status.replace("_", " ")}
                        </span>
                      </td>
                      <td>
                        <button
                          className="manage-button"
                          onClick={() => setEdit(member)}
                          aria-label={"Manage " + member.displayName}
                        >
                          <SlidersHorizontal size={16} /> Manage
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!data?.users.length && (
                <div className="empty-state">
                  <Search size={24} />
                  <h3>No matching employees</h3>
                  <p>Try another name or username.</p>
                </div>
              )}
            </div>
            <div className="table-footer">
              <span>
                {data?.total
                  ? `Showing ${(page - 1) * 20 + 1}–${Math.min(page * 20, data.total)} of ${data.total} employees`
                  : "No employees to display"}
              </span>
              <div>
                <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                <span>Page {page}</span>
                <button
                  disabled={page * 20 >= (data?.total || 0)}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      <div className="access-note">
        <span>
          <UserRoundCog size={20} />
        </span>
        <div>
          <strong>Access follows the person.</strong>
          <p>
            Changing a role signs the employee out. Their next sign-in uses the
            updated permissions.
          </p>
        </div>
      </div>
      {create && (
        <EmployeeCreate
          catalog={catalog}
          execute={execute}
          onClose={() => setCreate(false)}
          onCreated={(url) => {
            setCreate(false);
            credentialLink(url);
            refresh();
          }}
        />
      )}
      {edit && (
        <EmployeeEdit
          key={edit.id}
          member={edit}
          currentId={user.id}
          catalog={catalog}
          execute={execute}
          onClose={() => setEdit(null)}
          onChanged={() => {
            setEdit(null);
            refresh();
          }}
          onLink={(url) => {
            setEdit(null);
            credentialLink(url);
          }}
        />
      )}
      {link && (
        <Modal
          title="Share a private credential link"
          onClose={() => setLink("")}
        >
          <div className="link-intro">
            <span className="auth-icon">
              <KeyRound size={23} />
            </span>
            <p>
              Share this link directly with the verified employee. It can be
              used once and expires in 30 minutes.
            </p>
          </div>
          <label className="field">
            <span>Setup or reset link</span>
            <textarea readOnly value={link} rows={3} />
          </label>
          <button
            className="button primary full"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? <Check size={17} /> : <Copy size={17} />}{" "}
            {copied ? "Copied" : "Copy private link"}
          </button>
          <p className="subtle">
            The link will not be shown again after this dialog closes. You can
            issue a new one if needed.
          </p>
        </Modal>
      )}
    </>
  );
}
function EmployeeCreate({
  catalog,
  execute,
  onClose,
  onCreated,
}: {
  catalog: AccessCatalog;
  execute: Execute;
  onClose: () => void;
  onCreated: (url: string) => void;
}) {
  const [role, setRole] = useState<Role>("packing"),
    [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    try {
      await execute(async () => {
        const result = await api<{ setupUrl: string }>("/admin/users", "POST", {
          username: data.get("username"),
          displayName: data.get("displayName"),
          role: data.get("role"),
          scopes: [],
          workplaceId: data.get("workplaceId"),
        });
        onCreated(result.setupUrl);
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Add an employee" onClose={onClose}>
      <p className="subtle">
        Create an individual account. The employee will choose their own
        password using a private setup link.
      </p>
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span>Full name</span>
          <input
            name="displayName"
            autoComplete="off"
            maxLength={120}
            required
            autoFocus
          />
        </label>
        <label className="field">
          <span>Employee username</span>
          <input
            name="username"
            autoCapitalize="none"
            autoComplete="off"
            pattern="[A-Za-z0-9._\-]{3,64}"
            minLength={3}
            maxLength={64}
            required
          />
          <small>
            Letters, numbers, dots, underscores and hyphens. No spaces.
          </small>
        </label>
        <label className="field">
          <span>Role</span>
          <select
            name="role"
            value={role}
            onChange={(e) => {
              setRole(e.target.value as Role);
            }}
          >
            {catalog.roles.map((role) => (
              <option value={role.id} key={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Branch or factory</span>
          <select name="workplaceId" required>
            {catalog.workplaces?.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <Submit busy={busy}>Create account & setup link</Submit>
      </form>
    </Modal>
  );
}
function EmployeeEdit({
  member,
  currentId,
  catalog,
  execute,
  onClose,
  onChanged,
  onLink,
}: {
  member: StaffMember;
  currentId: string;
  catalog: AccessCatalog;
  execute: Execute;
  onClose: () => void;
  onChanged: () => void;
  onLink: (url: string) => void;
}) {
  const [workplace, setWorkplace] = useState(member.workplaceId),
    [role, setRole] = useState<Role>(member.role),
    [busy, setBusy] = useState(false);
  async function task(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await execute(fn);
    } finally {
      setBusy(false);
    }
  }
  function signedOutIfSelf() {
    if (member.id === currentId)
      window.dispatchEvent(new Event("accadio:session-ended"));
    else onChanged();
  }
  return (
    <Modal title={"Manage " + member.displayName} onClose={onClose}>
      <p className="subtle">
        @{member.username} · {roleLabels[member.role]}
      </p>
      <form
        className="stack edit-section"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          void task(async () => {
            await api("/admin/users/" + member.id, "PATCH", {
              displayName: data.get("displayName"),
              status: data.get("status"),
            });
            if (member.id === currentId && data.get("status") !== "active")
              signedOutIfSelf();
            else onChanged();
          });
        }}
      >
        <h3>Profile & account</h3>
        <label className="field">
          <span>Full name</span>
          <input
            name="displayName"
            defaultValue={member.displayName}
            maxLength={120}
            required
          />
        </label>
        <label className="field">
          <span>Account status</span>
          <select name="status" defaultValue={member.status}>
            {["active", "pending_setup", "suspended", "archived"].map(
              (status) => (
                <option key={status} value={status}>
                  {status.replace("_", " ")}
                </option>
              ),
            )}
          </select>
        </label>
        <Submit busy={busy}>Save account details</Submit>
      </form>
      <form
        className="stack edit-section"
        onSubmit={(e) => {
          e.preventDefault();
          void task(async () => {
            await api("/admin/users/" + member.id + "/access", "PUT", {
              role,
              workplaceId: workplace,
              scopes: [],
            });
            signedOutIfSelf();
          });
        }}
      >
        <h3>Role & permissions</h3>
        <label className="field">
          <span>Role</span>
          <select
            value={role}
            onChange={(e) => {
              setRole(e.target.value as Role);
            }}
          >
            {catalog.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Branch or factory</span>
          <select
            value={workplace}
            onChange={(e) => setWorkplace(e.target.value)}
          >
            {catalog.workplaces?.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <Submit busy={busy}>Save access & sign out employee</Submit>
      </form>
      <div className="stack edit-section">
        <h3>Account security</h3>
        <button
          className="button secondary"
          disabled={
            busy || !["active", "pending_setup"].includes(member.status)
          }
          onClick={() => {
            void task(async () => {
              const value = await api<{ setupUrl: string }>(
                "/admin/users/" + member.id + "/reset",
                "POST",
              );
              onLink(value.setupUrl);
            });
          }}
        >
          <KeyRound size={16} /> Issue{" "}
          {member.status === "pending_setup" ? "setup" : "password reset"} link
        </button>
        <button
          className="button danger"
          disabled={busy}
          onClick={() => {
            void task(async () => {
              await api(
                "/admin/users/" + member.id + "/revoke-sessions",
                "POST",
              );
              signedOutIfSelf();
            });
          }}
        >
          Sign out all employee devices
        </button>
      </div>
    </Modal>
  );
}
