import { mkdirSync, statSync, writeFileSync } from "fs";
import { join, relative, resolve, sep } from "path";
import type { ContextSnapshot } from "./types";

export interface PersistedContextFiles {
  contextPath: string;
  resourcesPath: string;
}

export function persistContextSnapshotToWorkspace(input: {
  workspacePath: string;
  snapshot: ContextSnapshot;
}): PersistedContextFiles {
  const workspaceRoot = resolve(input.workspacePath);
  const stats = statSync(workspaceRoot);
  if (!stats.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${workspaceRoot}`);
  }

  const contextDir = resolve(workspaceRoot, ".ai-dev");
  assertInsideWorkspace(workspaceRoot, contextDir);
  mkdirSync(contextDir, { recursive: true });

  const contextPath = join(contextDir, "context.md");
  const resourcesPath = join(contextDir, "resources.json");
  assertInsideWorkspace(workspaceRoot, contextPath);
  assertInsideWorkspace(workspaceRoot, resourcesPath);

  writeFileSync(contextPath, `${input.snapshot.contextMarkdown}\n`, "utf8");
  writeFileSync(resourcesPath, `${input.snapshot.resourcesJson}\n`, "utf8");

  return { contextPath, resourcesPath };
}

function assertInsideWorkspace(workspaceRoot: string, targetPath: string): void {
  const relativePath = relative(workspaceRoot, resolve(targetPath));
  if (relativePath === "" || relativePath === ".." || relativePath.startsWith(`..${sep}`)) {
    throw new Error(`Refusing to write outside workspace: ${targetPath}`);
  }
}
