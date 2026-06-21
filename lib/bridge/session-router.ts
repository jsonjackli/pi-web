import { getBridgePersistentStore } from "./persistent-store";

export interface SessionRoute {
  sessionId: string;
  workerId: string;
  workspaceId?: string;
  cwd?: string;
  sessionFile?: string;
  model?: { provider: string; modelId: string };
  updatedAt: number;
}

export class BridgeSessionRouter {
  private readonly routes = new Map<string, SessionRoute>();

  constructor() {
    for (const route of getBridgePersistentStore().readRoutes()) {
      this.routes.set(route.sessionId, route);
    }
  }

  bind(route: Omit<SessionRoute, "updatedAt"> & { updatedAt?: number }): SessionRoute {
    const next: SessionRoute = {
      ...route,
      updatedAt: route.updatedAt ?? Date.now(),
    };
    this.routes.set(next.sessionId, next);
    this.persist();
    return next;
  }

  get(sessionId: string): SessionRoute | undefined {
    return this.routes.get(sessionId);
  }

  getWorkerId(sessionId: string): string | undefined {
    return this.routes.get(sessionId)?.workerId;
  }

  unbind(sessionId: string): void {
    this.routes.delete(sessionId);
    this.persist();
  }

  unbindWorker(workerId: string): string[] {
    const removed: string[] = [];
    for (const [sessionId, route] of this.routes.entries()) {
      if (route.workerId === workerId) {
        this.routes.delete(sessionId);
        removed.push(sessionId);
      }
    }
    if (removed.length > 0) this.persist();
    return removed;
  }

  list(workerId?: string): SessionRoute[] {
    const all = [...this.routes.values()];
    return workerId ? all.filter((route) => route.workerId === workerId) : all;
  }

  replaceWorkerRoutes(workerId: string, routes: Array<Omit<SessionRoute, "workerId" | "updatedAt"> & { workerId?: string; updatedAt?: number }>): void {
    for (const [sessionId, route] of this.routes.entries()) {
      if (route.workerId === workerId) this.routes.delete(sessionId);
    }
    for (const route of routes) {
      this.routes.set(route.sessionId, {
        sessionId: route.sessionId,
        workerId,
        workspaceId: route.workspaceId,
        cwd: route.cwd,
        sessionFile: route.sessionFile,
        model: route.model,
        updatedAt: route.updatedAt ?? Date.now(),
      });
    }
    this.persist();
  }

  private persist(): void {
    getBridgePersistentStore().writeRoutes(this.list());
  }
}
