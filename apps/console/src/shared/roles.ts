// Who can do what in a workspace. Used by the API to refuse, and by the screens to
// hide what a person can't use.

export const ROLES = ["owner", "admin", "developer", "builder"] as const;
export type Role = (typeof ROLES)[number];

export const INVITE_ROLES = ["admin", "developer", "builder"] as const;

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  developer: "Developer",
  builder: "Builder",
};

export const ROLE_HELP: Record<Role, string> = {
  owner: "Everything, including deleting the workspace and changing roles.",
  admin: "Manage members, invites and settings, and everything a developer can.",
  developer: "Connect the app, edit and publish contracts, manage keys, use the test bench, read the audit log.",
  builder: "Read primitives and published contracts. Builds molds from release 3.",
};

export type Permission =
  | "workspace.delete"
  | "owners.manage"
  | "members.manage"
  | "settings.edit"
  | "contracts.edit"
  | "drafts.read"
  | "keys.manage"
  | "testbench.use"
  | "audit.read"
  | "activity.read"
  | "primitives.read";

const GRANTS: Record<Permission, readonly Role[]> = {
  "workspace.delete": ["owner"],
  "owners.manage": ["owner"],
  "members.manage": ["owner", "admin"],
  "settings.edit": ["owner", "admin"],
  "contracts.edit": ["owner", "admin", "developer"],
  "drafts.read": ["owner", "admin", "developer"],
  "keys.manage": ["owner", "admin", "developer"],
  "testbench.use": ["owner", "admin", "developer"],
  "audit.read": ["owner", "admin", "developer"],
  "activity.read": ["owner", "admin", "developer"],
  "primitives.read": ["owner", "admin", "developer", "builder"],
};

export function can(role: Role | null | undefined, permission: Permission): boolean {
  return role ? GRANTS[permission].includes(role) : false;
}

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && (ROLES as readonly string[]).includes(value);
