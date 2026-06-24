export type ExecutorRole = "viewer" | "developer" | "maintainer" | "admin";

const ROLE_RANK: Record<ExecutorRole, number> = {
  viewer: 0,
  developer: 1,
  maintainer: 2,
  admin: 3,
};

export function requireExecutorRole(req: Request, minimumRole: ExecutorRole): Response | null {
  if (process.env.PI_EXECUTOR_REQUIRE_ROLE !== "1") return null;
  const role = parseRole(req.headers.get("x-pi-role"));
  if (ROLE_RANK[role] >= ROLE_RANK[minimumRole]) return null;
  return Response.json({ error: `Requires executor role: ${minimumRole}` }, { status: 403 });
}

function parseRole(value: string | null): ExecutorRole {
  if (value === "viewer" || value === "developer" || value === "maintainer" || value === "admin") return value;
  return "viewer";
}
