import type { BridgeApprovalRequest } from "./protocol";
import { getBridgePersistentStore } from "./persistent-store";

export interface BridgeApprovalRecord extends BridgeApprovalRequest {
  status: "pending" | "approved" | "denied";
  createdAt: number;
  resolvedAt?: number;
}

export class BridgeApprovalStore {
  private readonly approvals = new Map<string, BridgeApprovalRecord>();

  add(request: BridgeApprovalRequest): BridgeApprovalRecord {
    const record: BridgeApprovalRecord = {
      ...request,
      status: "pending",
      createdAt: Date.now(),
    };
    this.approvals.set(request.approvalId, record);
    getBridgePersistentStore().appendApproval(request);
    return record;
  }

  resolve(approvalId: string, approved: boolean): BridgeApprovalRecord {
    const record = this.approvals.get(approvalId);
    if (!record) throw new Error(`Approval not found: ${approvalId}`);
    if (record.status !== "pending") return record;
    record.status = approved ? "approved" : "denied";
    record.resolvedAt = Date.now();
    getBridgePersistentStore().appendAudit({
      type: "approval_resolved",
      workerId: record.workerId,
      sessionId: record.sessionId,
      approvalId,
      ok: approved,
      message: approved ? "approved" : "denied",
    });
    return record;
  }

  list(status?: BridgeApprovalRecord["status"]): BridgeApprovalRecord[] {
    const records = [...this.approvals.values()].sort((a, b) => b.createdAt - a.createdAt);
    return status ? records.filter((record) => record.status === status) : records;
  }
}
