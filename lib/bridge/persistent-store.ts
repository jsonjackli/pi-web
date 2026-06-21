import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync, renameSync } from "fs";
import { dirname, join } from "path";
import { homedir } from "os";
import type { SessionRoute } from "./session-router";
import type { BridgeAgentEvent, BridgeApprovalRequest } from "./protocol";

export interface BridgeAuditEntry {
  timestamp: number;
  type: string;
  workerId?: string;
  sessionId?: string;
  requestId?: string;
  approvalId?: string;
  name?: string;
  ok?: boolean;
  message?: string;
  details?: unknown;
}

export interface PersistedWorkerSecret {
  tokenHash: string;
  workerId: string;
  encryptedSecret: string;
  createdAt: number;
  updatedAt: number;
}

interface BridgePersistedState {
  routes: SessionRoute[];
  workerSecrets: PersistedWorkerSecret[];
}

export class BridgePersistentStore {
  private readonly statePath = process.env.PI_BRIDGE_STATE_PATH ?? join(homedir(), ".pi-web", "bridge", "state.json");
  private readonly auditPath = process.env.PI_BRIDGE_AUDIT_PATH ?? join(homedir(), ".pi-web", "bridge", "audit.jsonl");
  private readonly eventPath = process.env.PI_BRIDGE_EVENT_PATH ?? join(homedir(), ".pi-web", "bridge", "events.jsonl");
  private readonly maxEventJournalBytes = Number(process.env.PI_BRIDGE_EVENT_MAX_BYTES ?? 64 * 1024 * 1024);

  readState(): BridgePersistedState {
    if (!existsSync(this.statePath)) return { routes: [], workerSecrets: [] };
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, "utf8")) as Partial<BridgePersistedState>;
      return {
        routes: Array.isArray(parsed.routes) ? parsed.routes : [],
        workerSecrets: Array.isArray(parsed.workerSecrets) ? parsed.workerSecrets : [],
      };
    } catch {
      return { routes: [], workerSecrets: [] };
    }
  }

  writeState(state: BridgePersistedState): void {
    mkdirSync(dirname(this.statePath), { recursive: true });
    writeFileSync(this.statePath, JSON.stringify(state, null, 2), "utf8");
  }

  readRoutes(): SessionRoute[] {
    return this.readState().routes;
  }

  writeRoutes(routes: SessionRoute[]): void {
    const state = this.readState();
    state.routes = routes;
    this.writeState(state);
  }

  readWorkerSecrets(): PersistedWorkerSecret[] {
    return this.readState().workerSecrets;
  }

  writeWorkerSecrets(workerSecrets: PersistedWorkerSecret[]): void {
    const state = this.readState();
    state.workerSecrets = workerSecrets;
    this.writeState(state);
  }

  appendAudit(entry: Omit<BridgeAuditEntry, "timestamp"> & { timestamp?: number }): void {
    mkdirSync(dirname(this.auditPath), { recursive: true });
    appendFileSync(this.auditPath, `${JSON.stringify({ ...entry, timestamp: entry.timestamp ?? Date.now() })}\n`, "utf8");
  }

  readAudit(limit = 200): BridgeAuditEntry[] {
    if (!existsSync(this.auditPath)) return [];
    const lines = readFileSync(this.auditPath, "utf8").trim().split("\n").filter(Boolean);
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line) as BridgeAuditEntry;
      } catch {
        return { timestamp: Date.now(), type: "audit_parse_error", message: line };
      }
    });
  }

  appendApproval(request: BridgeApprovalRequest): void {
    this.appendAudit({
      type: "approval_requested",
      workerId: request.workerId,
      sessionId: request.sessionId,
      approvalId: request.approvalId,
      message: request.message,
      details: { title: request.title, risk: request.risk },
    });
  }

  appendEvent(message: BridgeAgentEvent): string {
    mkdirSync(dirname(this.eventPath), { recursive: true });
    this.rotateEventJournalIfNeeded();
    const journalId = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
    appendFileSync(this.eventPath, `${JSON.stringify({ ...message, journalId })}\n`, "utf8");
    return journalId;
  }

  eventJournalSize(): number {
    if (!existsSync(this.eventPath)) return 0;
    try {
      return statSync(this.eventPath).size;
    } catch {
      return 0;
    }
  }

  readEventsSince(offset: number): { events: Array<BridgeAgentEvent & { journalId?: string }>; nextOffset: number } {
    if (!existsSync(this.eventPath)) return { events: [], nextOffset: 0 };
    const size = this.eventJournalSize();
    if (size <= offset) return { events: [], nextOffset: size };

    const start = offset > size ? 0 : offset;
    const raw = readFileSync(this.eventPath).subarray(start).toString("utf8");
    const events = raw.trim().split("\n").filter(Boolean).map((line) => {
      try {
        return JSON.parse(line) as BridgeAgentEvent & { journalId?: string };
      } catch {
        return null;
      }
    }).filter((event): event is BridgeAgentEvent & { journalId?: string } => Boolean(event));
    return { events, nextOffset: size };
  }

  readEvents(): Array<BridgeAgentEvent & { journalId?: string }> {
    if (!existsSync(this.eventPath)) return [];
    return readFileSync(this.eventPath, "utf8").trim().split("\n").filter(Boolean).map((line) => {
      try {
        return JSON.parse(line) as BridgeAgentEvent & { journalId?: string };
      } catch {
        return null;
      }
    }).filter((event): event is BridgeAgentEvent & { journalId?: string } => Boolean(event));
  }

  private rotateEventJournalIfNeeded(): void {
    if (this.maxEventJournalBytes <= 0 || !existsSync(this.eventPath)) return;
    if (this.eventJournalSize() < this.maxEventJournalBytes) return;
    const rotatedPath = `${this.eventPath}.${Date.now()}.old`;
    try {
      renameSync(this.eventPath, rotatedPath);
    } catch {
      // A failed rotation should not block live event delivery.
    }
  }
}

declare global {
  var __piBridgePersistentStore: BridgePersistentStore | undefined;
}

export function getBridgePersistentStore(): BridgePersistentStore {
  if (!globalThis.__piBridgePersistentStore) {
    globalThis.__piBridgePersistentStore = new BridgePersistentStore();
  }
  return globalThis.__piBridgePersistentStore;
}
