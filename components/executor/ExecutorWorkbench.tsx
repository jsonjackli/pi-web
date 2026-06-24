"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type {
  ContextSnapshot,
  ExecutionResourceRef,
  ExecutionRun,
  ExecutionRunEvent,
  ExecutionThreadMessage,
  ExecutionTicket,
  ExecutionTicketDetail,
  RequirementCallbackEvent,
  AgentProfile,
} from "@/lib/executor/types";
import type { AgentMessage, AssistantMessage, ToolResultMessage, UserMessage } from "@/lib/types";
import { EXECUTION_TICKET_STATUSES } from "@/lib/executor/types";

interface FormState {
  title: string;
  goal: string;
  acceptanceCriteria: string;
  sourceRequirementId: string;
  repoUrl: string;
  localPath: string;
  workerId: string;
  workspaceId: string;
  workspaceName: string;
  baseBranch: string;
  validationCommand: string;
  agentProvider: ExecutionTicket["agentProvider"];
  agentProfileId: string;
  resourceTitle: string;
  resourceUrl: string;
}

interface ApprovalInfo {
  approvalId: string;
  source: "bridge" | "executor";
  workerId: string;
  sessionId?: string;
  title: string;
  message: string;
  risk: "low" | "medium" | "high";
  status: "pending" | "approved" | "denied";
}

interface WorkerSummary {
  workerId: string;
  workerName?: string;
  platform: string;
  workspaces: Array<{ workspaceId: string; name?: string; cwd: string; enabled?: boolean }>;
  capabilities?: { agents: Array<{ type: ExecutionTicket["agentProvider"]; available: boolean; label?: string; configured?: boolean; reason?: string }> };
  defaultAgent?: ExecutionTicket["agentProvider"];
  lastSeenAt: number;
  activeSessionIds: string[];
}

interface WorkspaceOption {
  value: string;
  workerId: string;
  workerName?: string;
  workspaceId: string;
  workspaceName?: string;
  cwd: string;
  platform: string;
  capabilities?: WorkerSummary["capabilities"];
  defaultAgent?: ExecutionTicket["agentProvider"];
  activeSessionCount: number;
}

const emptyForm: FormState = {
  title: "",
  goal: "",
  acceptanceCriteria: "",
  sourceRequirementId: "",
  repoUrl: "",
  localPath: "",
  workerId: "",
  workspaceId: "",
  workspaceName: "",
  baseBranch: "main",
  validationCommand: "",
  agentProvider: "pi",
  agentProfileId: "",
  resourceTitle: "",
  resourceUrl: "",
};

export function ExecutorWorkbench() {
  const router = useRouter();
  const params = useSearchParams();
  const [tickets, setTickets] = useState<ExecutionTicket[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExecutionTicketDetail | null>(null);
  const [form, setForm] = useState<FormState>(() => ({
    ...emptyForm,
    sourceRequirementId: params.get("requirementId") ?? "",
    title: params.get("title") ?? "",
    repoUrl: params.get("repoUrl") ?? "",
    localPath: params.get("localPath") ?? "",
  }));
  const [draftMessage, setDraftMessage] = useState("");
  const [runMessage, setRunMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [editForm, setEditForm] = useState<(FormState & { status: ExecutionTicket["status"]; currentBranch: string; currentPrUrl: string; agentProfileId: string }) | null>(null);
  const [resourceDraft, setResourceDraft] = useState({ type: "document", title: "", url: "", description: "" });
  const [editResources, setEditResources] = useState<ExecutionResourceRef[]>([]);
  const [transcript, setTranscript] = useState<{ messages: AgentMessage[]; sessionPath?: string } | null>(null);
  const [callbacks, setCallbacks] = useState<RequirementCallbackEvent[]>([]);
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([]);
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [profileDrafts, setProfileDrafts] = useState<Record<string, { name: string; cliCommand: string }>>({});
  const [workers, setWorkers] = useState<WorkerSummary[]>([]);
  const [workerInviteUrl, setWorkerInviteUrl] = useState("");

  const selectedTicket = detail?.ticket ?? tickets.find((ticket) => ticket.id === selectedId) ?? null;
  const latestRun = detail?.runs[0] ?? null;
  const latestSnapshot = detail?.snapshots[0] ?? null;
  const runEvents = useMemo(() => {
    if (!latestRun || !detail) return [];
    return detail.runEvents.filter((event) => event.runId === latestRun.id);
  }, [detail, latestRun]);
  const filteredTickets = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return tickets.filter((ticket) => {
      const matchesStatus = statusFilter === "all" || ticket.status === statusFilter;
      if (!matchesStatus) return false;
      if (!normalizedQuery) return true;
      const haystack = [
        ticket.key,
        ticket.title,
        ticket.goal,
        ticket.sourceRequirementId,
        ticket.repo.repoUrl,
        ticket.repo.localPath,
      ].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [query, statusFilter, tickets]);
  const selectedCreateProfile = profiles.find((profile) => profile.id === form.agentProfileId)
    ?? profiles.find((profile) => profile.provider === form.agentProvider && profile.isTeamDefault);
  const matchingCreateProfiles = useMemo(
    () => profiles.filter((profile) => profile.provider === form.agentProvider),
    [form.agentProvider, profiles]
  );
  const workspaceOptions = useMemo<WorkspaceOption[]>(() => (
    workers.flatMap((worker) => worker.workspaces
      .filter((workspace) => workspace.enabled !== false)
      .map((workspace) => ({
        value: `${worker.workerId}::${workspace.workspaceId}`,
        workerId: worker.workerId,
        workerName: worker.workerName,
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.name,
        cwd: workspace.cwd,
        platform: worker.platform,
        capabilities: worker.capabilities,
        defaultAgent: worker.defaultAgent,
        activeSessionCount: worker.activeSessionIds.length,
      })))
  ), [workers]);
  const selectedWorkspace = workspaceOptions.find((option) => option.value === `${form.workerId}::${form.workspaceId}`) ?? null;
  const availableAgents = useMemo(() => availableAgentsForWorkspace(selectedWorkspace), [selectedWorkspace]);
  const selectedAgentAvailable = availableAgents.some((agent) => agent.type === form.agentProvider && agent.available);
  const createProviderReady = selectedWorkspace
    ? selectedAgentAvailable
    : form.agentProvider === "pi" || Boolean(selectedCreateProfile?.cliCommand?.trim());
  const hasExecutionLocation = Boolean(form.localPath.trim());
  const canCreateTicket = Boolean(form.title.trim()) && hasExecutionLocation && createProviderReady;
  const createDisabledReason = !form.title.trim()
    ? "先填写标题"
    : !hasExecutionLocation
      ? "先选择 Worker workspace 或填写本地仓库路径"
      : !createProviderReady
        ? "当前执行方式不可用"
        : "";

  const loadTickets = useCallback(async () => {
    const res = await fetch("/api/executor/tickets", { cache: "no-store" });
    if (!res.ok) throw new Error(`Failed to load tickets: HTTP ${res.status}`);
    const data = await res.json() as { tickets: ExecutionTicket[] };
    setTickets(data.tickets);
    setSelectedId((current) => {
      const urlTicketId = params.get("ticket");
      if (urlTicketId && data.tickets.some((ticket) => ticket.id === urlTicketId)) return urlTicketId;
      if (current && data.tickets.some((ticket) => ticket.id === current)) return current;
      return null;
    });
  }, [params]);

  const loadDetail = useCallback(async (id: string) => {
    const res = await fetch(`/api/executor/tickets/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`Failed to load ticket: HTTP ${res.status}`);
    const data = await res.json() as ExecutionTicketDetail;
    setDetail(data);
  }, []);

  const loadCallbacks = useCallback(async () => {
    const res = await fetch("/api/executor/callbacks?limit=20", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json() as { callbacks: RequirementCallbackEvent[] };
    setCallbacks(data.callbacks);
  }, []);

  const loadApprovals = useCallback(async () => {
    const [bridgeRes, executorRes] = await Promise.all([
      fetch("/api/approvals?status=pending", { cache: "no-store" }),
      fetch("/api/executor/approvals?status=pending", { cache: "no-store" }),
    ]);
    const bridgeData = bridgeRes.ok ? await bridgeRes.json() as { approvals: Omit<ApprovalInfo, "source">[] } : { approvals: [] };
    const executorData = executorRes.ok ? await executorRes.json() as {
      approvals: Array<{ id: string; runId: string; title: string; message: string; risk: ApprovalInfo["risk"]; status: ApprovalInfo["status"] }>;
    } : { approvals: [] };
    setApprovals([
      ...(bridgeData.approvals ?? []).map((approval) => ({ ...approval, source: "bridge" as const })),
      ...(executorData.approvals ?? []).map((approval) => ({
        approvalId: approval.id,
        source: "executor" as const,
        workerId: "executor",
        sessionId: approval.runId,
        title: approval.title,
        message: approval.message,
        risk: approval.risk,
        status: approval.status,
      })),
    ]);
  }, []);

  const loadProfiles = useCallback(async () => {
    const res = await fetch("/api/executor/agent-profiles", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json() as { profiles: AgentProfile[] };
    setProfiles(data.profiles);
  }, []);

  const loadWorkers = useCallback(async () => {
    const res = await fetch("/api/workers", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json() as { workers: WorkerSummary[] };
    setWorkers(data.workers ?? []);
  }, []);

  useEffect(() => {
    void loadTickets().catch((err) => setError(err instanceof Error ? err.message : String(err)));
    void loadCallbacks();
    void loadApprovals();
    void loadProfiles();
    void loadWorkers();
  }, [loadApprovals, loadCallbacks, loadProfiles, loadTickets, loadWorkers]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [loadDetail, selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const current = params.get("ticket");
    if (current === selectedId) return;
    const next = new URLSearchParams(params.toString());
    next.set("ticket", selectedId);
    router.replace(`/executor?${next.toString()}`, { scroll: false });
  }, [params, router, selectedId]);

  useEffect(() => {
    if (!detail?.ticket) {
      setEditForm(null);
      setEditResources([]);
      return;
    }
    const ticket = detail.ticket;
    setEditForm({
      title: ticket.title,
      goal: ticket.goal,
      acceptanceCriteria: ticket.acceptanceCriteria,
      sourceRequirementId: ticket.sourceRequirementId ?? "",
      repoUrl: ticket.repo.repoUrl ?? "",
      localPath: ticket.repo.localPath ?? "",
      workerId: ticket.repo.workerId ?? "",
      workspaceId: ticket.repo.workspaceId ?? "",
      workspaceName: ticket.repo.workspaceName ?? "",
      baseBranch: ticket.repo.baseBranch ?? "",
      validationCommand: ticket.repo.validationCommand ?? "",
      agentProvider: ticket.agentProvider,
      agentProfileId: ticket.agentProfileId ?? "",
      resourceTitle: "",
      resourceUrl: "",
      status: ticket.status,
      currentBranch: ticket.repo.currentBranch ?? "",
      currentPrUrl: ticket.repo.currentPrUrl ?? "",
    });
    setEditResources(ticket.resourceRefs);
  }, [detail?.ticket]);

  useEffect(() => {
    if (!selectedId) return;
    const timer = setInterval(() => {
      void loadDetail(selectedId).catch(() => {});
      void loadTickets().catch(() => {});
      void loadCallbacks();
      void loadApprovals();
      void loadWorkers();
    }, 3000);
    return () => clearInterval(timer);
  }, [loadApprovals, loadCallbacks, loadDetail, loadTickets, loadWorkers, selectedId]);

  useEffect(() => {
    if (!latestRun?.sessionId) {
      setTranscript(null);
      return;
    }
    let cancelled = false;
    const loadTranscript = async () => {
      const res = await fetch(`/api/executor/runs/${encodeURIComponent(latestRun.id)}/session`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json() as { messages: AgentMessage[]; sessionPath?: string };
      if (!cancelled) setTranscript({ messages: data.messages, sessionPath: data.sessionPath });
    };
    void loadTranscript();
    const timer = setInterval(() => void loadTranscript(), 4000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [latestRun?.id, latestRun?.sessionId]);

  const createTicket = async () => {
    setBusy(true);
    setError(null);
    try {
      const resourceRefs = form.resourceTitle.trim()
        ? [{
            id: "primary-resource",
            type: "document",
            title: form.resourceTitle.trim(),
            url: form.resourceUrl.trim() || undefined,
          }]
        : [];
      const res = await fetch("/api/executor/tickets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: form.title,
          goal: form.goal.trim() || form.title.trim(),
          acceptanceCriteria: form.acceptanceCriteria,
          sourceRequirementId: form.sourceRequirementId,
          repo: {
            repoUrl: form.repoUrl || undefined,
            localPath: form.localPath || undefined,
            workerId: form.workerId || undefined,
            workspaceId: form.workspaceId || undefined,
            workspaceName: form.workspaceName || undefined,
            baseBranch: form.baseBranch || undefined,
            validationCommand: form.validationCommand || undefined,
          },
          resourceRefs,
          agentProvider: form.agentProvider,
          agentProfileId: form.agentProfileId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const ticket = (data as { ticket: ExecutionTicket }).ticket;
      const runRes = await fetch(`/api/executor/tickets/${encodeURIComponent(ticket.id)}/session-runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotencyKey: `task-create:${ticket.id}` }),
      });
      const runData = await runRes.json().catch(() => ({})) as { sessionId?: string; error?: string };
      if (!runRes.ok || runData.error) throw new Error(runData.error ?? `HTTP ${runRes.status}`);
      setForm(emptyForm);
      await loadTickets();
      if (runData.sessionId) {
        router.push(`/?session=${encodeURIComponent(runData.sessionId)}&task=${encodeURIComponent(ticket.id)}`);
      } else {
        setSelectedId(ticket.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveAgentProfile = async (provider: ExecutionTicket["agentProvider"], makeDefault = true) => {
    const draft = profileDrafts[provider] ?? { name: "", cliCommand: "" };
    const name = draft.name.trim() || `${provider} default`;
    const cliCommand = draft.cliCommand.trim();
    if (!cliCommand) {
      setError("cliCommand is required for CLI-backed providers.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/executor/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          provider,
          cliCommand,
          isTeamDefault: makeDefault,
        }),
      });
      const data = await res.json().catch(() => ({})) as { profile?: AgentProfile; error?: string };
      if (!res.ok || data.error || !data.profile) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadProfiles();
      if (provider === form.agentProvider) {
        setForm((prev) => ({ ...prev, agentProfileId: data.profile!.id }));
      }
      if (editForm && provider === editForm.agentProvider) {
        setEditForm((prev) => prev && ({ ...prev, agentProfileId: data.profile!.id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const selectTicket = (ticketId: string) => {
    const ticket = tickets.find((item) => item.id === ticketId);
    if (ticket?.primarySessionId) {
      router.push(`/?session=${encodeURIComponent(ticket.primarySessionId)}&task=${encodeURIComponent(ticket.id)}`);
      return;
    }
    setSelectedId(ticketId);
    const next = new URLSearchParams(params.toString());
    next.set("ticket", ticketId);
    router.replace(`/executor?${next.toString()}`, { scroll: false });
  };

  const startNewTask = () => {
    setSelectedId(null);
    setDetail(null);
    setEditForm(null);
    setEditResources([]);
    setDraftMessage("");
    setRunMessage("");
    setError(null);
    router.replace("/executor", { scroll: false });
  };

  const createWorkerInvite = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/workers/runtime-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverUrl: window.location.origin }),
      });
      const data = await res.json().catch(() => ({})) as { setupUrl?: string; error?: string };
      if (!res.ok || data.error || !data.setupUrl) throw new Error(data.error ?? `HTTP ${res.status}`);
      setWorkerInviteUrl(`bash scripts/pi-macos.sh setup '${data.setupUrl}'`);
      await navigator.clipboard?.writeText(`bash scripts/pi-macos.sh setup '${data.setupUrl}'`).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveTicket = async () => {
    if (!selectedId || !editForm) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/executor/tickets/${encodeURIComponent(selectedId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: editForm.title,
          goal: editForm.goal,
          acceptanceCriteria: editForm.acceptanceCriteria,
          status: editForm.status,
          repo: {
            repoUrl: editForm.repoUrl || undefined,
            localPath: editForm.localPath || undefined,
            workerId: editForm.workerId || undefined,
            workspaceId: editForm.workspaceId || undefined,
            workspaceName: editForm.workspaceName || undefined,
            baseBranch: editForm.baseBranch || undefined,
            currentBranch: editForm.currentBranch || undefined,
            currentPrUrl: editForm.currentPrUrl || undefined,
            validationCommand: editForm.validationCommand || undefined,
          },
          resourceRefs: editResources,
          agentProvider: editForm.agentProvider,
          agentProfileId: editForm.agentProfileId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadDetail(selectedId);
      await loadTickets();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addResource = () => {
    if (!resourceDraft.title.trim()) return;
    setEditResources((prev) => [
      ...prev,
      {
        id: `resource-${Date.now()}`,
        type: resourceDraft.type as ExecutionResourceRef["type"],
        title: resourceDraft.title.trim(),
        url: resourceDraft.url.trim() || undefined,
        description: resourceDraft.description.trim() || undefined,
      },
    ]);
    setResourceDraft({ type: "document", title: "", url: "", description: "" });
  };

  const addMessage = async () => {
    if (!selectedId || !draftMessage.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/executor/tickets/${encodeURIComponent(selectedId)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: draftMessage }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setDraftMessage("");
      await loadDetail(selectedId);
      await loadTickets();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const startRun = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/executor/tickets/${encodeURIComponent(selectedId)}/session-runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: runMessage }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setRunMessage("");
      const sessionId = (data as { sessionId?: string }).sessionId;
      await loadDetail(selectedId);
      await loadTickets();
      if (sessionId) router.push(`/?session=${encodeURIComponent(sessionId)}&task=${encodeURIComponent(selectedId)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const abortRun = async (run: ExecutionRun) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/executor/runs/${encodeURIComponent(run.id)}/abort`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (selectedId) await loadDetail(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const retryRun = async (run: ExecutionRun) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/executor/runs/${encodeURIComponent(run.id)}/retry`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (selectedId) await loadDetail(selectedId);
      await loadTickets();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const retryCallback = async (callbackId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/executor/callbacks/${encodeURIComponent(callbackId)}/retry`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadCallbacks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const resolveApproval = async (approval: ApprovalInfo, approved: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const path = approval.source === "executor"
        ? `/api/executor/approvals/${encodeURIComponent(approval.approvalId)}`
        : `/api/approvals/${encodeURIComponent(approval.approvalId)}`;
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approved }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="executor-shell">
      <aside className="executor-sidebar">
        <div className="executor-sidebar-header">
          <Link className="executor-link" href="/">Pi Chat</Link>
          <span className="executor-title">AI Executor</span>
        </div>
        <div className="executor-filter-panel">
          <button className="executor-new-task" type="button" onClick={startNewTask}>
            新建 Task
          </button>
          <button className="executor-secondary" type="button" disabled={busy} onClick={createWorkerInvite}>
            添加 Worker
          </button>
          {workerInviteUrl && (
            <div className="executor-invite-box">
              <span>已复制邀请命令</span>
              <code>{workerInviteUrl}</code>
            </div>
          )}
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tickets"
            aria-label="Search execution tickets"
          />
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by status">
            <option value="all">All statuses</option>
            {EXECUTION_TICKET_STATUSES.map((status) => (
              <option key={status} value={status}>{status}</option>
            ))}
          </select>
        </div>
        <div className="executor-ticket-list">
          {filteredTickets.map((ticket) => (
            <button
              key={ticket.id}
              className={`executor-ticket-row${ticket.id === selectedId ? " selected" : ""}`}
              onClick={() => selectTicket(ticket.id)}
            >
              <span>{ticket.key}</span>
              <strong>{ticket.title}</strong>
              <em>{ticket.status}</em>
            </button>
          ))}
          {tickets.length === 0 && (
            <div className="executor-empty">
              Start by creating an execution ticket from a requirement, repo path, and acceptance criteria.
            </div>
          )}
          {tickets.length > 0 && filteredTickets.length === 0 && (
            <div className="executor-empty">No tickets match the current filter.</div>
          )}
        </div>
      </aside>

      <main className="executor-main">
        <section className="executor-panel executor-create">
          <div className="executor-section-head">
            <div>
              <h1>新建 Task Session</h1>
              <p>先创建 Task，随后自动进入承载执行过程的 Pi Chat session。</p>
            </div>
            <div className="executor-create-action">
              <button className="executor-primary" disabled={busy || !canCreateTicket} onClick={createTicket}>
                创建并进入 Task Session
              </button>
              {!canCreateTicket && <span>{createDisabledReason}</span>}
            </div>
          </div>
          <div className="executor-grid two">
            <Field label="标题" value={form.title} onChange={(value) => setForm((prev) => ({ ...prev, title: value }))} />
            <Field label="需求 ID" value={form.sourceRequirementId} onChange={(value) => setForm((prev) => ({ ...prev, sourceRequirementId: value }))} />
            <Field label="仓库 URL" value={form.repoUrl} onChange={(value) => setForm((prev) => ({ ...prev, repoUrl: value }))} />
            <WorkspaceCards
              value={form.workerId && form.workspaceId ? `${form.workerId}::${form.workspaceId}` : ""}
              options={workspaceOptions}
              onChange={(option) => setForm((prev) => ({
                ...prev,
                workerId: option?.workerId ?? "",
                workspaceId: option?.workspaceId ?? "",
                workspaceName: option?.workspaceName ?? "",
                localPath: option?.cwd ?? prev.localPath,
                agentProvider: option ? preferredAgentForWorkspace(option) : "pi",
                agentProfileId: "",
              }))}
            />
            <Field label="本地仓库路径" value={form.localPath} onChange={(value) => setForm((prev) => ({ ...prev, localPath: value }))} />
            <Field label="Base branch" value={form.baseBranch} onChange={(value) => setForm((prev) => ({ ...prev, baseBranch: value }))} />
            <Field label="验证命令" value={form.validationCommand} onChange={(value) => setForm((prev) => ({ ...prev, validationCommand: value }))} />
            <AgentChoice
              provider={form.agentProvider}
              agents={availableAgents}
              onChange={(value) => setForm((prev) => ({ ...prev, agentProvider: value, agentProfileId: "" }))}
            />
            {form.agentProvider !== "pi" && (
              <details className="executor-advanced">
                <summary>高级：本机 CLI profile</summary>
                <ProfileField
                  provider={form.agentProvider}
                  value={form.agentProfileId}
                  profiles={profiles}
                  onChange={(value) => setForm((prev) => ({ ...prev, agentProfileId: value }))}
                />
                <AgentProfileSetup
                  provider={form.agentProvider}
                  profiles={matchingCreateProfiles}
                  draft={profileDrafts[form.agentProvider] ?? { name: `${form.agentProvider} default`, cliCommand: defaultCliCommand(form.agentProvider) }}
                  busy={busy}
                  onDraftChange={(draft) => setProfileDrafts((prev) => ({ ...prev, [form.agentProvider]: draft }))}
                  onSave={() => saveAgentProfile(form.agentProvider)}
                />
              </details>
            )}
            <Field label="资源标题" value={form.resourceTitle} onChange={(value) => setForm((prev) => ({ ...prev, resourceTitle: value }))} />
            <Field label="资源链接" value={form.resourceUrl} onChange={(value) => setForm((prev) => ({ ...prev, resourceUrl: value }))} />
          </div>
          <TextField label="开发目标（可选，不填则使用标题）" value={form.goal} onChange={(value) => setForm((prev) => ({ ...prev, goal: value }))} />
          <TextField label="验收标准" value={form.acceptanceCriteria} onChange={(value) => setForm((prev) => ({ ...prev, acceptanceCriteria: value }))} />
          {error && <div className="executor-error">{error}</div>}
          {!createProviderReady && selectedWorkspace && (
            <div className="executor-error">这个 Worker 还没有配置 {agentLabel(form.agentProvider)} 能力。请在 Worker Center 生成 setup link，让开发者在自己的电脑上启用对应 Agent。</div>
          )}
          {!createProviderReady && !selectedWorkspace && form.agentProvider !== "pi" && (
            <div className="executor-error">手动路径模式下使用 {agentLabel(form.agentProvider)} 需要在高级设置里配置本机 CLI profile。</div>
          )}
        </section>

        <section className="executor-content-grid">
          <div className="executor-panel">
            <TicketDetail ticket={selectedTicket} messages={detail?.messages ?? []} />
            {selectedTicket && editForm && (
              <details className="executor-settings">
                <summary>Ticket Settings</summary>
                <div className="executor-grid two">
                  <Field label="标题" value={editForm.title} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, title: value }))} />
                  <label className="executor-field">
                    <span>状态</span>
                    <select value={editForm.status} onChange={(event) => setEditForm((prev) => prev && ({ ...prev, status: event.target.value as ExecutionTicket["status"] }))}>
                      {EXECUTION_TICKET_STATUSES.map((status) => (
                        <option key={status} value={status}>{status}</option>
                      ))}
                    </select>
                  </label>
                  <Field label="仓库 URL" value={editForm.repoUrl} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, repoUrl: value }))} />
                  <WorkspaceField
                    value={editForm.workerId && editForm.workspaceId ? `${editForm.workerId}::${editForm.workspaceId}` : ""}
                    options={workspaceOptions}
                    onChange={(option) => setEditForm((prev) => prev && ({
                      ...prev,
                      workerId: option?.workerId ?? "",
                      workspaceId: option?.workspaceId ?? "",
                      workspaceName: option?.workspaceName ?? "",
                      localPath: option?.cwd ?? prev.localPath,
                    }))}
                  />
                  <Field label="本地仓库路径" value={editForm.localPath} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, localPath: value }))} />
                  <Field label="Base branch" value={editForm.baseBranch} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, baseBranch: value }))} />
                  <Field label="Current branch" value={editForm.currentBranch} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, currentBranch: value }))} />
                  <Field label="Current PR" value={editForm.currentPrUrl} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, currentPrUrl: value }))} />
                  <Field label="验证命令" value={editForm.validationCommand} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, validationCommand: value }))} />
                  <ProviderField value={editForm.agentProvider} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, agentProvider: value, agentProfileId: "" }))} />
                  <ProfileField provider={editForm.agentProvider} value={editForm.agentProfileId} profiles={profiles} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, agentProfileId: value }))} />
                  {editForm.agentProvider !== "pi" && (
                    <AgentProfileSetup
                      provider={editForm.agentProvider}
                      profiles={profiles.filter((profile) => profile.provider === editForm.agentProvider)}
                      draft={profileDrafts[editForm.agentProvider] ?? { name: `${editForm.agentProvider} default`, cliCommand: defaultCliCommand(editForm.agentProvider) }}
                      busy={busy}
                      onDraftChange={(draft) => setProfileDrafts((prev) => ({ ...prev, [editForm.agentProvider]: draft }))}
                      onSave={() => saveAgentProfile(editForm.agentProvider)}
                    />
                  )}
                </div>
                <TextField label="开发目标" value={editForm.goal} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, goal: value }))} />
                <TextField label="验收标准" value={editForm.acceptanceCriteria} onChange={(value) => setEditForm((prev) => prev && ({ ...prev, acceptanceCriteria: value }))} />
                <ResourceEditor
                  resources={editResources}
                  draft={resourceDraft}
                  onDraftChange={setResourceDraft}
                  onAdd={addResource}
                  onRemove={(resourceId) => setEditResources((prev) => prev.filter((resource) => resource.id !== resourceId))}
                />
                <button className="executor-secondary" disabled={busy || !editForm.title.trim() || !editForm.goal.trim()} onClick={saveTicket}>保存执行单设置</button>
              </details>
            )}
            {selectedTicket && (
              <div className="executor-actions">
                <TextField label="追加反馈" value={draftMessage} onChange={setDraftMessage} placeholder="这里写返工意见、补充约束或人工确认..." />
                <button className="executor-secondary" disabled={busy || !draftMessage.trim()} onClick={addMessage}>追加到线程</button>
                <TextField label="启动 run 时的补充说明" value={runMessage} onChange={setRunMessage} placeholder="可留空；需要本次 run 特别注意的点写这里。" />
                <button className="executor-primary" disabled={busy} onClick={startRun}>启动 Pi Run</button>
              </div>
            )}
          </div>

          <div className="executor-panel">
            <RunPanel run={latestRun} events={runEvents} snapshot={latestSnapshot} transcript={transcript} onAbort={abortRun} onRetry={retryRun} busy={busy} />
            <ApprovalPanel approvals={approvals} busy={busy} onResolve={resolveApproval} />
            <CallbackPanel callbacks={callbacks} busy={busy} onRetry={retryCallback} />
          </div>
        </section>
      </main>
    </div>
  );
}

function ResourceEditor({
  resources,
  draft,
  onDraftChange,
  onAdd,
  onRemove,
}: {
  resources: ExecutionResourceRef[];
  draft: { type: string; title: string; url: string; description: string };
  onDraftChange: (draft: { type: string; title: string; url: string; description: string }) => void;
  onAdd: () => void;
  onRemove: (resourceId: string) => void;
}) {
  return (
    <div className="executor-resource-editor">
      <div className="executor-block">
        <h3>Resources</h3>
        {resources.length === 0 && <p>No resources attached yet.</p>}
        {resources.map((resource) => (
          <div className="executor-resource-row" key={resource.id}>
            <span>{resource.type}</span>
            <strong>{resource.title}</strong>
            {resource.url && <a className="executor-link" href={resource.url} target="_blank" rel="noreferrer">Open</a>}
            <button className="executor-danger" type="button" onClick={() => onRemove(resource.id)}>Remove</button>
          </div>
        ))}
      </div>
      <div className="executor-grid two">
        <label className="executor-field">
          <span>资源类型</span>
          <select value={draft.type} onChange={(event) => onDraftChange({ ...draft, type: event.target.value })}>
            {["requirement", "knowledge", "prototype", "document", "repository", "other"].map((type) => (
              <option key={type} value={type}>{type}</option>
            ))}
          </select>
        </label>
        <Field label="资源标题" value={draft.title} onChange={(value) => onDraftChange({ ...draft, title: value })} />
        <Field label="资源链接" value={draft.url} onChange={(value) => onDraftChange({ ...draft, url: value })} />
        <Field label="资源说明" value={draft.description} onChange={(value) => onDraftChange({ ...draft, description: value })} />
      </div>
      <button className="executor-secondary" type="button" disabled={!draft.title.trim()} onClick={onAdd}>添加资源</button>
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="executor-field">
      <span>{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function ProviderField({ value, onChange }: { value: ExecutionTicket["agentProvider"]; onChange: (value: ExecutionTicket["agentProvider"]) => void }) {
  const providers: ExecutionTicket["agentProvider"][] = ["pi", "codex", "claude", "gemini", "generic-cli"];
  return (
    <label className="executor-field">
      <span>Agent provider</span>
      <select value={value} onChange={(event) => onChange(event.target.value as ExecutionTicket["agentProvider"])}>
        {providers.map((provider) => (
          <option key={provider} value={provider}>{provider}</option>
        ))}
      </select>
    </label>
  );
}

function WorkspaceCards({
  value,
  options,
  onChange,
}: {
  value: string;
  options: WorkspaceOption[];
  onChange: (option: WorkspaceOption | null) => void;
}) {
  return (
    <div className="executor-wizard-section">
      <div className="executor-wizard-label">选择执行位置</div>
      <div className="executor-workspace-cards">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              className={`executor-workspace-card${selected ? " selected" : ""}`}
              onClick={() => onChange(option)}
            >
              <strong>{option.workspaceName || option.workspaceId}</strong>
              <span>{option.workerName || option.workerId}</span>
              <em>{option.cwd}</em>
              <small>{preferredAgentForWorkspace(option)} · {option.activeSessionCount} active</small>
            </button>
          );
        })}
        <button
          type="button"
          className={`executor-workspace-card manual${value ? "" : " selected"}`}
          onClick={() => onChange(null)}
        >
          <strong>手动输入路径</strong>
          <span>{options.length ? "不指定 Worker" : "暂无在线 Worker"}</span>
          <em>适合本机调试或临时 workspace</em>
          <small>默认 Pi</small>
        </button>
      </div>
    </div>
  );
}

function AgentChoice({
  provider,
  agents,
  onChange,
}: {
  provider: ExecutionTicket["agentProvider"];
  agents: Array<{ type: ExecutionTicket["agentProvider"]; available: boolean; label: string; reason?: string }>;
  onChange: (value: ExecutionTicket["agentProvider"]) => void;
}) {
  return (
    <div className="executor-wizard-section">
      <div className="executor-wizard-label">执行方式</div>
      <div className="executor-agent-cards">
        {agents.map((agent) => (
          <button
            key={agent.type}
            type="button"
            className={`executor-agent-card${agent.type === provider ? " selected" : ""}`}
            disabled={!agent.available}
            title={agent.reason}
            onClick={() => onChange(agent.type)}
          >
            <strong>{agent.label}</strong>
            <span>{agent.available ? "可用" : "未配置"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function WorkspaceField({
  value,
  options,
  onChange,
}: {
  value: string;
  options: WorkspaceOption[];
  onChange: (option: WorkspaceOption | null) => void;
}) {
  return (
    <label className="executor-field">
      <span>执行 Worker / 工作空间</span>
      <select
        value={value}
        onChange={(event) => {
          const selected = options.find((option) => option.value === event.target.value) ?? null;
          onChange(selected);
        }}
      >
        <option value="">{options.length ? "手动输入本地仓库路径" : "暂无在线 worker，手动输入路径"}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {(option.workerName || option.workerId)} / {(option.workspaceName || option.workspaceId)} · {option.cwd}
          </option>
        ))}
      </select>
    </label>
  );
}

function ProfileField({
  provider,
  value,
  profiles,
  onChange,
}: {
  provider: ExecutionTicket["agentProvider"];
  value: string;
  profiles: AgentProfile[];
  onChange: (value: string) => void;
}) {
  const matching = profiles.filter((profile) => profile.provider === provider);
  return (
    <label className="executor-field">
      <span>Agent profile</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} disabled={provider === "pi" && matching.length === 0}>
        <option value="">{provider === "pi" ? "Default Pi profile" : "Select profile or team default"}</option>
        {matching.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name}{profile.isTeamDefault ? " (team default)" : ""}{profile.cliCommand ? "" : " / missing cliCommand"}
          </option>
        ))}
      </select>
    </label>
  );
}

function AgentProfileSetup({
  provider,
  profiles,
  draft,
  busy,
  onDraftChange,
  onSave,
}: {
  provider: ExecutionTicket["agentProvider"];
  profiles: AgentProfile[];
  draft: { name: string; cliCommand: string };
  busy: boolean;
  onDraftChange: (draft: { name: string; cliCommand: string }) => void;
  onSave: () => void;
}) {
  const hasRunnableProfile = profiles.some((profile) => profile.cliCommand?.trim());
  return (
    <div className="executor-profile-setup">
      <div className="executor-profile-setup-head">
        <div>
          <strong>{hasRunnableProfile ? "配置或替换 Agent Profile" : "需要先配置 Agent Profile"}</strong>
          <p>{provider} 通过 CLI adapter 运行，需要一条 cliCommand 来启动对应命令。</p>
        </div>
        {profiles.length > 0 && <span>{profiles.length} profile</span>}
      </div>
      <div className="executor-grid two">
        <Field label="Profile 名称" value={draft.name} onChange={(value) => onDraftChange({ ...draft, name: value })} />
        <Field label="cliCommand" value={draft.cliCommand} onChange={(value) => onDraftChange({ ...draft, cliCommand: value })} />
      </div>
      <button className="executor-secondary" type="button" disabled={busy || !draft.cliCommand.trim()} onClick={onSave}>
        保存为默认 Profile
      </button>
    </div>
  );
}

function defaultCliCommand(provider: ExecutionTicket["agentProvider"]) {
  switch (provider) {
    case "codex":
      return "codex exec --skip-git-repo-check -";
    case "claude":
      return "claude -p";
    case "gemini":
      return "gemini";
    case "generic-cli":
      return "";
    case "pi":
    default:
      return "";
  }
}

function availableAgentsForWorkspace(option: WorkspaceOption | null) {
  if (option && !option.capabilities) {
    return (["pi", "codex", "claude", "gemini", "generic-cli"] as ExecutionTicket["agentProvider"][]).map((type) => ({
      type,
      available: type !== "generic-cli",
      label: agentLabel(type),
      reason: type === "generic-cli" ? "Generic CLI needs an explicit advanced profile." : "Worker has not reported capabilities yet; selection is allowed and will be validated at run time.",
    }));
  }
  const agents = option?.capabilities?.agents ?? [{ type: "pi" as const, available: true, label: "Pi" }];
  const byType = new Map(agents.map((agent) => [agent.type, agent]));
  return (["pi", "codex", "claude", "gemini", "generic-cli"] as ExecutionTicket["agentProvider"][]).map((type) => {
    const agent = byType.get(type);
    return {
      type,
      available: agent?.available ?? type === "pi",
      label: agent?.label ?? agentLabel(type),
      reason: agent?.reason,
    };
  });
}

function preferredAgentForWorkspace(option: WorkspaceOption): ExecutionTicket["agentProvider"] {
  const agents = availableAgentsForWorkspace(option);
  const defaultAgent = option.defaultAgent && agents.find((agent) => agent.type === option.defaultAgent && agent.available);
  return defaultAgent?.type ?? agents.find((agent) => agent.available && agent.type !== "generic-cli")?.type ?? "pi";
}

function agentLabel(provider: ExecutionTicket["agentProvider"]) {
  switch (provider) {
    case "pi":
      return "Pi";
    case "codex":
      return "Codex";
    case "claude":
      return "Claude";
    case "gemini":
      return "Gemini";
    case "generic-cli":
      return "Generic CLI";
  }
}

function TextField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string }) {
  return (
    <label className="executor-field">
      <span>{label}</span>
      <textarea value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} rows={4} />
    </label>
  );
}

function TicketDetail({ ticket, messages }: { ticket: ExecutionTicket | null; messages: ExecutionThreadMessage[] }) {
  if (!ticket) return <div className="executor-empty">Select or create an execution ticket.</div>;
  return (
    <>
      <div className="executor-section-head compact">
        <div>
          <h2>{ticket.title}</h2>
          <p>{ticket.key} · {ticket.status} · {ticket.agentProvider}</p>
        </div>
        {ticket.repo.currentPrUrl && <a className="executor-link" href={ticket.repo.currentPrUrl} target="_blank" rel="noreferrer">PR</a>}
      </div>
      <div className="executor-meta">
        <span>Requirement: {ticket.sourceRequirementId || "-"}</span>
        <span>Worker: {ticket.repo.workerId || "auto/manual"}</span>
        <span>Workspace: {ticket.repo.workspaceName || ticket.repo.workspaceId || "-"}</span>
        <span>Repo: {ticket.repo.repoUrl || ticket.repo.localPath || "-"}</span>
        <span>Branch: {ticket.repo.currentBranch || ticket.repo.baseBranch || "-"}</span>
      </div>
      <div className="executor-block">
        <h3>Goal</h3>
        <p>{ticket.goal}</p>
      </div>
      <div className="executor-block">
        <h3>Acceptance</h3>
        <p>{ticket.acceptanceCriteria || "No acceptance criteria yet."}</p>
      </div>
      <div className="executor-thread">
        <h3>Thread</h3>
        {messages.map((message) => (
          <div className="executor-message" key={message.id}>
            <span>{message.authorType}{message.authorName ? ` / ${message.authorName}` : ""}</span>
            <p>{message.content}</p>
          </div>
        ))}
      </div>
    </>
  );
}

function RunPanel({ run, events, snapshot, transcript, onAbort, onRetry, busy }: {
  run: ExecutionRun | null;
  events: ExecutionRunEvent[];
  snapshot: ContextSnapshot | null;
  transcript: { messages: AgentMessage[]; sessionPath?: string } | null;
  onAbort: (run: ExecutionRun) => void;
  onRetry: (run: ExecutionRun) => void;
  busy: boolean;
}) {
  if (!run) return <div className="executor-empty">No run yet. Start a Pi run from the selected execution ticket.</div>;
  return (
    <>
      <div className="executor-section-head compact">
        <div>
          <h2>Latest Run</h2>
          <p>{run.id.slice(0, 8)} · {run.status}</p>
        </div>
        {(run.status === "running_agent" || run.status === "starting_agent" || run.status === "queued") && (
          <button className="executor-danger" disabled={busy} onClick={() => onAbort(run)}>Abort</button>
        )}
        {(run.status === "failed" || run.status === "interrupted" || run.status === "cancelled") && (
          <button className="executor-secondary" disabled={busy} onClick={() => onRetry(run)}>Retry</button>
        )}
      </div>
      <div className="executor-meta">
        <span>Session: {run.sessionId || "-"}</span>
        <span>Branch: {run.branch || "-"}</span>
        <span>Commit: {run.commitSha || "-"}</span>
        <span>PR: {run.prUrl || "-"}</span>
        <span>Failure: {run.failureReason || "-"}</span>
      </div>
      {run.testSummary && (
        <details className="executor-snapshot">
          <summary>Validation Summary</summary>
          <pre>{run.testSummary}</pre>
        </details>
      )}
      {run.changedFiles && run.changedFiles.length > 0 && (
        <div className="executor-block">
          <h3>Changed Files</h3>
          <p>{run.changedFiles.join("\n")}</p>
        </div>
      )}
      {snapshot?.workspaceContextPath && (
        <div className="executor-meta">
          <span>Context file: {snapshot.workspaceContextPath}</span>
          <span>Resources file: {snapshot.workspaceResourcesPath || "-"}</span>
        </div>
      )}
      <div className="executor-timeline">
        {events.map((event) => (
          <div className="executor-event" key={event.id}>
            <span>{new Date(event.createdAt).toLocaleTimeString()} · {event.type}</span>
            <p>{event.message}</p>
          </div>
        ))}
        {events.length === 0 && <div className="executor-empty">Waiting for run events...</div>}
      </div>
      {transcript && (
        <details className="executor-snapshot">
          <summary>Linked Pi Transcript ({transcript.messages.length})</summary>
          {transcript.sessionPath && <p className="executor-dim">Source: {transcript.sessionPath}</p>}
          <div className="executor-transcript">
            {transcript.messages.map((message, index) => (
              <TranscriptMessage key={index} message={message} />
            ))}
          </div>
        </details>
      )}
      {snapshot && (
        <details className="executor-snapshot">
          <summary>Context Snapshot (read-only)</summary>
          {snapshot.diff && (
            <p className="executor-dim">
              Changed: {snapshot.diff.changedFields.length > 0 ? snapshot.diff.changedFields.join(", ") : "none"}
            </p>
          )}
          <pre>{snapshot.contextMarkdown}</pre>
        </details>
      )}
    </>
  );
}

function CallbackPanel({ callbacks, busy, onRetry }: {
  callbacks: RequirementCallbackEvent[];
  busy: boolean;
  onRetry: (callbackId: string) => void;
}) {
  if (callbacks.length === 0) return null;
  return (
    <details className="executor-snapshot">
      <summary>Requirement Callback Audit</summary>
      <div className="executor-transcript">
        {callbacks.map((callback) => (
          <div className="executor-transcript-message" key={callback.id}>
            <span>{callback.eventType} · {callback.deliveryStatus} · attempts {callback.attempts}</span>
            <p>
              {callback.ticketKey} / {callback.runId.slice(0, 8)}
              {callback.statusCode ? `\nHTTP ${callback.statusCode}` : ""}
              {callback.error ? `\n${callback.error}` : ""}
            </p>
            {(callback.deliveryStatus === "failed" || callback.deliveryStatus === "skipped") && (
              <button className="executor-secondary" disabled={busy} onClick={() => onRetry(callback.id)}>Retry callback</button>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

function ApprovalPanel({ approvals, busy, onResolve }: {
  approvals: ApprovalInfo[];
  busy: boolean;
  onResolve: (approval: ApprovalInfo, approved: boolean) => void;
}) {
  if (approvals.length === 0) return null;
  return (
    <details className="executor-snapshot" open>
      <summary>Pending Approvals</summary>
      <div className="executor-transcript">
        {approvals.map((approval) => (
          <div className="executor-transcript-message" key={approval.approvalId}>
            <span>{approval.source} · {approval.risk} · {approval.workerId}{approval.sessionId ? ` · ${approval.sessionId}` : ""}</span>
            <p>{approval.title}\n{approval.message}</p>
            <div className="executor-actions-row">
              <button className="executor-secondary" disabled={busy} onClick={() => onResolve(approval, true)}>Approve</button>
              <button className="executor-danger" disabled={busy} onClick={() => onResolve(approval, false)}>Deny</button>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function TranscriptMessage({ message }: { message: AgentMessage }) {
  const role = message.role;
  const text = messageToText(message);
  if (!text) return null;
  return (
    <div className="executor-transcript-message">
      <span>{role}</span>
      <p>{text}</p>
    </div>
  );
}

function messageToText(message: AgentMessage): string {
  if (message.role === "user") {
    const user = message as UserMessage;
    return typeof user.content === "string"
      ? user.content
      : user.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
  }
  if (message.role === "assistant") {
    const assistant = message as AssistantMessage;
    const text = assistant.content.map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "thinking") return `[thinking] ${block.thinking}`;
      if (block.type === "toolCall") return `[tool] ${block.toolName} ${JSON.stringify(block.input)}`;
      if (block.type === "image") return "[image]";
      return "";
    }).filter(Boolean).join("\n");
    return assistant.errorMessage ? `${text}\nError: ${assistant.errorMessage}`.trim() : text;
  }
  if (message.role === "toolResult") {
    const toolResult = message as ToolResultMessage;
    return toolResult.content.map((block) => block.type === "text" ? block.text : "[image]").join("\n");
  }
  if (message.role === "custom") {
    return typeof message.content === "string" ? message.content : message.content.map((block) => block.type === "text" ? block.text : "[image]").join("\n");
  }
  return "";
}
