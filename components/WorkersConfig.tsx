"use client";

import { useCallback, useEffect, useState } from "react";

interface WorkerInfo {
  workerId: string;
  workerName?: string;
  platform: string;
  cwd?: string;
  workspaces?: Array<{ workspaceId: string; name?: string; cwd: string; enabled?: boolean }>;
  capabilities?: { agents: Array<{ type: string; available: boolean; label?: string; configured?: boolean; reason?: string }> };
  defaultAgent?: string;
  version?: string;
  protocolVersion: number;
  connectedAt: number;
  lastSeenAt: number;
  activeSessionIds: string[];
  upgradeRecommended?: boolean;
}

interface PairingState {
  token: string;
  expiresAt: number;
  command: string;
}

interface RuntimeSetupState {
  id: string;
  setupUrl: string;
  serverUrl: string;
  expiresAt: number;
}

interface ApprovalInfo {
  approvalId: string;
  workerId: string;
  sessionId?: string;
  title: string;
  message: string;
  risk: "low" | "medium" | "high";
  status: "pending" | "approved" | "denied";
  createdAt: number;
}

interface AuditInfo {
  timestamp: number;
  type: string;
  workerId?: string;
  sessionId?: string;
  approvalId?: string;
  name?: string;
  ok?: boolean;
  message?: string;
}

function formatTime(value: number): string {
  if (!value) return "unknown";
  return new Date(value).toLocaleString();
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function CommandBlock({ title, command, copied, onCopy }: { title: string; command: string; copied: boolean; onCopy: () => void }) {
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 5 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-muted)" }}>{title}</div>
        <button onClick={onCopy} style={{ height: 24, padding: "0 8px", border: "1px solid var(--border)", borderRadius: 5, background: copied ? "rgba(34,197,94,0.14)" : "var(--bg)", color: copied ? "#22c55e" : "var(--text-muted)", cursor: "pointer", fontSize: 11 }}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre style={{ margin: 0, padding: 10, borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)", fontSize: 11, overflowX: "auto", fontFamily: "var(--font-mono)" }}>{command}</pre>
    </div>
  );
}

export function WorkersConfig({ onClose }: { onClose: () => void }) {
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [pairing, setPairing] = useState<PairingState | null>(null);
  const [runtimeSetup, setRuntimeSetup] = useState<RuntimeSetupState | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([]);
  const [audit, setAudit] = useState<AuditInfo[]>([]);
  const [copied, setCopied] = useState<string | null>(null);

  const loadWorkers = useCallback(() => {
    setLoading(true);
    setError(null);
    fetch("/api/workers")
      .then((r) => r.json())
      .then((d: { workers?: WorkerInfo[]; error?: string }) => {
        if (d.error) {
          setError(d.error);
          return;
        }
        const list = d.workers ?? [];
        setWorkers(list);
        setSelectedWorkerId((current) => current && list.some((w) => w.workerId === current) ? current : list[0]?.workerId ?? null);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  const loadBridgeActivity = useCallback(() => {
    Promise.all([
      fetch("/api/approvals").then((r) => r.json()).catch((e) => ({ error: String(e) })),
      fetch("/api/bridge/audit?limit=50").then((r) => r.json()).catch((e) => ({ error: String(e) })),
    ]).then(([approvalData, auditData]: [{ approvals?: ApprovalInfo[]; error?: string }, { audit?: AuditInfo[]; error?: string }]) => {
      if (!approvalData.error) setApprovals(approvalData.approvals ?? []);
      if (!auditData.error) setAudit(auditData.audit ?? []);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    setServerUrl(window.location.origin);
    loadWorkers();
    loadBridgeActivity();
    const timer = setInterval(() => {
      loadWorkers();
      loadBridgeActivity();
    }, 5000);
    return () => clearInterval(timer);
  }, [loadBridgeActivity, loadWorkers]);

  const createPairing = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/workers/pairing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverUrl: serverUrl.trim() || window.location.origin }),
      });
      const data = await res.json() as PairingState & { error?: string };
      if (!res.ok || data.error) {
        setError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setPairing(data);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [serverUrl]);

  const createRuntimeSetup = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/workers/runtime-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverUrl: serverUrl.trim() || window.location.origin,
        }),
      });
      const data = await res.json() as RuntimeSetupState & { error?: string };
      if (!res.ok || data.error) {
        setError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setRuntimeSetup(data);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [serverUrl]);

  const revokeWorker = useCallback(async (workerId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/workers/${encodeURIComponent(workerId)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        setError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      loadWorkers();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [loadWorkers]);

  const resolveApproval = useCallback(async (approvalId: string, approved: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/approvals/${encodeURIComponent(approvalId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        setError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      loadBridgeActivity();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [loadBridgeActivity]);

  const selectedWorker = workers.find((worker) => worker.workerId === selectedWorkerId) ?? null;
  const normalizedServerUrl = serverUrl.trim() || (typeof window !== "undefined" ? window.location.origin : "");
  const workerCommand = pairing
    ? `bash scripts/pi-macos.sh runtime ${shellQuote(normalizedServerUrl)} --token ${shellQuote(pairing.token)}`
    : `bash scripts/pi-macos.sh runtime ${shellQuote(normalizedServerUrl)}`;
  const setupCommand = runtimeSetup
    ? `bash scripts/pi-macos.sh setup ${shellQuote(runtimeSetup.setupUrl)}`
    : "Click Create setup link, then run the generated command on the runtime Mac.";
  const webCommand = "bash scripts/pi-macos.sh web";
  const localCommand = "bash scripts/pi-macos.sh local";

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 1600);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div style={{ width: 760, height: "68vh", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, display: "flex", flexDirection: "column", boxShadow: "0 8px 32px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text)" }}>Worker Center</span>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>invite developer Macs and route tasks</span>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "2px 6px" }}>x</button>
        </div>

        <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
          <div style={{ width: 220, borderRight: "1px solid var(--border)", background: "var(--bg-panel)", display: "flex", flexDirection: "column" }}>
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 6px" }}>
              {loading ? (
                <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>Loading...</div>
              ) : workers.length === 0 ? (
                <div style={{ padding: "10px 8px", fontSize: 11, color: "var(--text-dim)" }}>No workers online</div>
              ) : workers.map((worker) => {
                const selected = worker.workerId === selectedWorkerId;
                return (
                  <button
                    key={worker.workerId}
                    onClick={() => setSelectedWorkerId(worker.workerId)}
                    style={{ width: "100%", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 3, padding: "8px", border: "none", borderRadius: 5, background: selected ? "var(--bg-selected)" : "none", color: "var(--text)", cursor: "pointer", textAlign: "left" }}
                    onMouseEnter={(e) => { if (!selected) e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { if (!selected) e.currentTarget.style.background = "none"; }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, maxWidth: "100%" }}>
                      <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#22c55e", flexShrink: 0 }} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{worker.workerName || worker.workerId}</span>
                    </span>
                    <span style={{ fontSize: 10, color: "var(--text-dim)" }}>{worker.platform}</span>
                  </button>
                );
              })}
            </div>
            <div style={{ padding: 8, borderTop: "1px solid var(--border)", display: "flex", gap: 6 }}>
              <button onClick={createRuntimeSetup} disabled={busy} style={{ flex: 1, height: 28, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg)", color: "var(--text)", cursor: busy ? "not-allowed" : "pointer", fontSize: 12 }}>Setup</button>
              <button onClick={loadWorkers} disabled={busy} title="Refresh" style={{ width: 32, height: 28, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg)", color: "var(--text-muted)", cursor: busy ? "not-allowed" : "pointer", fontSize: 12 }}>R</button>
            </div>
          </div>

          <div style={{ flex: 1, overflowY: "auto", padding: 18 }}>
            {error && <div style={{ marginBottom: 12, padding: 8, border: "1px solid rgba(239,68,68,0.35)", borderRadius: 5, color: "#ef4444", fontSize: 12 }}>{error}</div>}

            <div style={{ marginBottom: 18, padding: 12, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>macOS runtime pairing</div>
                  <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)" }}>Use this when web runs on one Mac and runtime executes on another Mac.</div>
                </div>
                <button onClick={createRuntimeSetup} disabled={busy} style={{ height: 28, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg)", color: "var(--text)", cursor: busy ? "not-allowed" : "pointer", fontSize: 12 }}>Create setup link</button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 8, marginBottom: 10 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 10, color: "var(--text-dim)", fontWeight: 700, textTransform: "uppercase" }}>
                  Server URL
                  <input value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="http://192.168.1.26:30146" style={{ height: 30, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg)", color: "var(--text)", padding: "0 8px", fontSize: 12, fontFamily: "var(--font-mono)" }} />
                </label>
              </div>
              <CommandBlock
                title="Run on this web Mac"
                command={webCommand}
                copied={copied === "web"}
                onCopy={() => copyText("web", webCommand)}
              />
              <CommandBlock
                title={runtimeSetup ? "Run on the runtime Mac" : "Runtime Mac setup"}
                command={setupCommand}
                copied={copied === "setup"}
                onCopy={() => copyText("setup", setupCommand)}
              />
              {runtimeSetup && (
                <div style={{ marginTop: 8, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
                  Setup link expires {formatTime(runtimeSetup.expiresAt)}. It only carries the server URL and a short-lived pairing token; runtime path and name are configured on the runtime Mac.
                </div>
              )}
              <CommandBlock
                title="Direct runtime command"
                command={workerCommand}
                copied={copied === "worker"}
                onCopy={() => copyText("worker", workerCommand)}
              />
              <CommandBlock
                title="Single-Mac local mode"
                command={localCommand}
                copied={copied === "local"}
                onCopy={() => copyText("local", localCommand)}
              />
              <button onClick={createPairing} disabled={busy} style={{ marginTop: 10, height: 26, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 5, background: "transparent", color: "var(--text-muted)", cursor: busy ? "not-allowed" : "pointer", fontSize: 11 }}>Generate raw token fallback</button>
              {pairing?.token && <div style={{ marginTop: 8, fontSize: 11, color: "var(--text-dim)" }}>Token expires {formatTime(pairing.expiresAt)}</div>}
            </div>

            {selectedWorker ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>{selectedWorker.workerName || selectedWorker.workerId}</div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{selectedWorker.workerId}</div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  {[
                    ["Platform", selectedWorker.platform],
                    ["Version", selectedWorker.version ?? "unknown"],
                    ["Protocol", String(selectedWorker.protocolVersion)],
                    ["Upgrade", selectedWorker.upgradeRecommended ? "recommended" : "current"],
                    ["Sessions", String(selectedWorker.activeSessionIds.length)],
                    ["Connected", formatTime(selectedWorker.connectedAt)],
                    ["Last seen", formatTime(selectedWorker.lastSeenAt)],
                  ].map(([label, value]) => (
                    <div key={label} style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 5 }}>
                      <div style={{ fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", fontWeight: 700 }}>{label}</div>
                      <div style={{ marginTop: 4, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{value}</div>
                    </div>
                  ))}
                </div>
                {selectedWorker.cwd && (
                  <div style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 5 }}>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", fontWeight: 700 }}>cwd</div>
                    <div style={{ marginTop: 4, fontSize: 11, color: "var(--text)", fontFamily: "var(--font-mono)", overflowWrap: "anywhere" }}>{selectedWorker.cwd}</div>
                  </div>
                )}
                {selectedWorker.workspaces && selectedWorker.workspaces.length > 0 && (
                  <div style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 5 }}>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", fontWeight: 700 }}>workspaces</div>
                    <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 5 }}>
                      {selectedWorker.workspaces.map((workspace) => (
                        <div key={workspace.workspaceId} style={{ fontSize: 11, color: workspace.enabled === false ? "var(--text-dim)" : "var(--text)", fontFamily: "var(--font-mono)", overflowWrap: "anywhere" }}>
                          {workspace.name || workspace.workspaceId}: {workspace.cwd}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 5 }}>
                  <div style={{ fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", fontWeight: 700 }}>agent capabilities</div>
                  <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {(selectedWorker.capabilities?.agents ?? [{ type: "pi", available: true, label: "Pi" }]).map((agent) => (
                      <span
                        key={agent.type}
                        title={agent.reason}
                        style={{
                          border: "1px solid var(--border)",
                          borderRadius: 999,
                          padding: "3px 8px",
                          fontSize: 11,
                          color: agent.available ? "var(--text)" : "var(--text-dim)",
                          background: agent.type === selectedWorker.defaultAgent ? "var(--bg-selected)" : "var(--bg)",
                        }}
                      >
                        {agent.label || agent.type}{agent.available ? "" : " unavailable"}{agent.type === selectedWorker.defaultAgent ? " default" : ""}
                      </span>
                    ))}
                  </div>
                </div>
                <button onClick={() => revokeWorker(selectedWorker.workerId)} disabled={busy} style={{ alignSelf: "flex-start", height: 28, padding: "0 10px", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 5, background: "none", color: "#ef4444", cursor: busy ? "not-allowed" : "pointer", fontSize: 12 }}>Revoke</button>
              </div>
            ) : (
                <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6 }}>Create a setup link to invite a developer Mac as a worker.</div>
            )}

            <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>Pending approvals</div>
              {approvals.filter((approval) => approval.status === "pending").length === 0 ? (
                <div style={{ fontSize: 11, color: "var(--text-dim)" }}>No pending approvals</div>
              ) : approvals.filter((approval) => approval.status === "pending").map((approval) => (
                <div key={approval.approvalId} style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg-panel)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>{approval.title}</div>
                    <div style={{ fontSize: 10, color: approval.risk === "high" ? "#ef4444" : "var(--text-muted)", textTransform: "uppercase" }}>{approval.risk}</div>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-muted)", overflowWrap: "anywhere" }}>{approval.message}</div>
                  <div style={{ marginTop: 8, display: "flex", gap: 6 }}>
                    <button onClick={() => resolveApproval(approval.approvalId, true)} disabled={busy} style={{ height: 26, padding: "0 10px", border: "1px solid rgba(34,197,94,0.4)", borderRadius: 5, background: "none", color: "#22c55e", cursor: busy ? "not-allowed" : "pointer", fontSize: 12 }}>Approve</button>
                    <button onClick={() => resolveApproval(approval.approvalId, false)} disabled={busy} style={{ height: 26, padding: "0 10px", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 5, background: "none", color: "#ef4444", cursor: busy ? "not-allowed" : "pointer", fontSize: 12 }}>Deny</button>
                  </div>
                </div>
              ))}

              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)", marginTop: 6 }}>Audit log</div>
              <div style={{ maxHeight: 150, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 5 }}>
                {audit.length === 0 ? (
                  <div style={{ padding: 10, fontSize: 11, color: "var(--text-dim)" }}>No audit entries</div>
                ) : audit.slice(-20).reverse().map((entry, index) => (
                  <div key={`${entry.timestamp}-${index}`} style={{ padding: "7px 9px", borderBottom: index === Math.min(audit.length, 20) - 1 ? "none" : "1px solid var(--border)" }}>
                    <div style={{ fontSize: 11, color: "var(--text)", fontFamily: "var(--font-mono)" }}>{entry.type}{entry.name ? `:${entry.name}` : ""}</div>
                    <div style={{ marginTop: 2, fontSize: 10, color: "var(--text-dim)" }}>{formatTime(entry.timestamp)}{entry.message ? ` - ${entry.message}` : ""}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
