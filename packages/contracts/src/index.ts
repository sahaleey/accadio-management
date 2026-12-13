export * from "./documents.ts";
export * from "./inventory.ts";
export * from "./dashboard.ts";
export * from "./collections.ts";
export * from "./orders.ts";
export const roles = [
  "owner",
  "admin",
  "packing",
  "production",
  "rider",
] as const;
export type Role = (typeof roles)[number];
export type AccountStatus =
  "pending_setup" | "active" | "suspended" | "archived";
export const roleLabels: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  packing: "Packing",
  production: "Production",
  rider: "Delivery Rider",
};
export interface Scope {
  kind?: string;
  brandId: string;
  branchId: string;
  brand: string;
  branch: string;
}
export interface StaffSession {
  workplaceId?: string;
  factoryAccess?: boolean;
  id: string;
  username: string;
  displayName: string;
  role: Role;
  scopes: Scope[];
  permissions: string[];
  homePath: string;
  expiresAt: string;
}
export interface StaffMember {
  workplaceId?: string;
  factoryAccess?: boolean;
  id: string;
  username: string;
  displayName: string;
  role: Role;
  status: AccountStatus;
  scopes: Scope[];
  createdAt: string;
}
export interface AccessCatalog {
  workplaces?: { id: string; name: string; kind: string }[];
  roles: { id: Role; name: string }[];
  scopes: Scope[];
}
export interface ApiErrorBody {
  code: string;
  message: string;
  requestId?: string;
  fieldErrors?: Record<string, string[]>;
}
export const homeFor = (role: Role) => "/" + role;
export function safeDestination(
  value: string | null | undefined,
  user: Pick<StaffSession, "role" | "scopes">,
): string {
  const fallback =
    user.scopes.length || user.role === "owner"
      ? homeFor(user.role)
      : "/access-pending";
  if (
    !value ||
    value.includes("\\") ||
    /[\u0000-\u0020]/.test(value) ||
    !value.startsWith("/") ||
    value.startsWith("//")
  )
    return fallback;
  try {
    const url = new URL(value, "https://accadio.invalid");
    const allowed = [homeFor(user.role), "/account", "/access-pending"];
    if (/^\/handover\/[0-9a-f-]{36}$/i.test(url.pathname)) return url.pathname;
    return url.origin === "https://accadio.invalid" &&
      allowed.some(
        (path) => url.pathname === path || url.pathname.startsWith(path + "/"),
      )
      ? url.pathname + url.search
      : fallback;
  } catch {
    return fallback;
  }
}
export * from "./alerts.ts";
export * from "./proofs.ts";
export * from "./reports.ts";
