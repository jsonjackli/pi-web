import { randomUUID } from "crypto";
import { cacheSessionPath, getAgentDir } from "./session-reader";
import { loadPiCodingAgent } from "./pi-coding-agent-loader";
import type { AgentSessionLike, ToolInfo } from "./pi-types";

// ============================================================================
// Types
// ============================================================================

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

type EventListener = (event: AgentEvent) => void;

type RunPhase = "accepted" | "waiting_model" | "streaming" | "running_tools" | "aborting" | "ended" | "error";

interface ActiveRunState {
  turnId: string;
  ownerId?: string;
  commandType: string;
  phase: RunPhase;
  startedAt: number;
  lastEventAt: number;
  abortRequestedAt?: number;
  firstTokenAt?: number;
}

const ABORT_TIMEOUT_MS = 8_000;

// ============================================================================
// AgentSessionWrapper
// Wraps AgentSession with the same interface the rest of the app expects
// ============================================================================

export class AgentSessionWrapper {
  private listeners: EventListener[] = [];
  private unsubscribe: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private onDestroyCallback: (() => void) | null = null;
  private _alive = true;
  private activeRun: ActiveRunState | null = null;
  private abortTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(public readonly inner: AgentSessionLike) {}

  get sessionId(): string {
    return this.inner.sessionId;
  }

  get sessionFile(): string {
    return this.inner.sessionFile ?? "";
  }

  isAlive(): boolean {
    return this._alive;
  }

  start(): void {
    this.unsubscribe = this.inner.subscribe((event: AgentEvent) => {
      this.resetIdleTimer();
      this.handleInnerEvent(event);
    });
    this.resetIdleTimer();
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.destroy(), 10 * 60 * 1000);
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i !== -1) this.listeners.splice(i, 1);
    };
  }

  onDestroy(cb: () => void): void {
    this.onDestroyCallback = cb;
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    this.resetIdleTimer();
    const type = command.type as string;

    switch (type) {
      case "prompt": {
        const run = this.startRun(command, "prompt");
        const promptImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        this.runInBackground(run, () => this.inner.prompt(command.message as string, promptImages?.length ? { images: promptImages } : undefined));
        return { accepted: true, turnId: run.turnId };
      }

      case "abort": {
        const turnId = typeof command.turnId === "string" ? command.turnId : this.activeRun?.turnId;
        const run = turnId && this.activeRun?.turnId === turnId ? this.activeRun : this.activeRun;
        if (run) {
          run.phase = "aborting";
          run.abortRequestedAt = Date.now();
          run.lastEventAt = run.abortRequestedAt;
          this.emitRunEvent("run_abort_requested", run);
        }
        await this.inner.abort();
        if (run) {
          this.emitRunEvent("run_abort_ack", run);
          this.armAbortTimeout(run);
        }
        return { accepted: true, turnId: run?.turnId ?? turnId };
      }

      case "get_state": {
        const model = this.inner.model;
        const contextUsage = this.inner.getContextUsage();
        return {
          sessionId: this.inner.sessionId,
          sessionFile: this.inner.sessionFile ?? "",
          isStreaming: this.inner.isStreaming,
          isCompacting: this.inner.isCompacting,
          activeTurnId: this.activeRun?.turnId,
          phase: this.activeRun?.phase ?? (this.inner.isStreaming ? "streaming" : null),
          startedAt: this.activeRun?.startedAt,
          lastEventAt: this.activeRun?.lastEventAt,
          abortRequestedAt: this.activeRun?.abortRequestedAt,
          activeRun: this.activeRun ? { ...this.activeRun } : null,
          autoCompactionEnabled: this.inner.autoCompactionEnabled,
          autoRetryEnabled: this.inner.autoRetryEnabled,
          model: model ? { id: model.id, provider: model.provider } : undefined,
          messageCount: 0,
          pendingMessageCount: 0,
          contextUsage: contextUsage
            ? { percent: contextUsage.percent, contextWindow: contextUsage.contextWindow, tokens: contextUsage.tokens }
            : null,
          systemPrompt: this.inner.agent.state?.systemPrompt ?? "",
          thinkingLevel: this.inner.agent.state?.thinkingLevel ?? "off",
        };
      }

      case "set_model": {
        const { provider, modelId } = command as { provider: string; modelId: string };
        const registry = this.inner.modelRegistry;
        const model = registry.find(provider, modelId);
        if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);
        await this.inner.setModel(model);
        return { id: model.id, provider: model.provider };
      }

      case "fork": {
        const entryId = command.entryId as string;
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;

        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

        const entry = sessionManager.getEntry(entryId);
        if (!entry) throw new Error("Invalid entry ID for forking");

        const sessionDir = sessionManager.getSessionDir();
        const { SessionManager } = await loadPiCodingAgent();
        let newSessionFile: string;

        if (!entry.parentId) {
          // Fork before the first message: create an empty session linked to this one
          const newManager = SessionManager.create(sessionManager.getCwd(), sessionDir);
          newManager.newSession({ parentSession: currentSessionFile });
          newSessionFile = newManager.getSessionFile() as string;
        } else {
          // Fork after some history: copy path up to (but not including) the fork point
          const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
          const forkedPath = sourceManager.createBranchedSession(entry.parentId);
          if (!forkedPath) throw new Error("Failed to create forked session");
          newSessionFile = forkedPath;
        }

        const newSessionId = SessionManager.open(newSessionFile, sessionDir).getSessionId();
        cacheSessionPath(newSessionId, newSessionFile);
        this.destroy();
        return { cancelled: false, newSessionId };
      }

      case "navigate_tree": {
        const result = await this.inner.navigateTree(command.targetId as string, {});
        return { cancelled: result.cancelled };
      }

      case "set_thinking_level": {
        const level = command.level as string;
        this.inner.setThinkingLevel(level);
        // setThinkingLevel clamps xhigh→high for models where supportsXhigh()===false.
        // If the model has DeepSeek thinking compat (reasoningEffortMap maps xhigh→max),
        // force the state back so the compat layer can use it correctly.
        if (level === "xhigh" && (this.inner.model as { compat?: { thinkingFormat?: string } } | null)?.compat?.thinkingFormat === "deepseek" && this.inner.agent?.state) {
          this.inner.agent.state.thinkingLevel = "xhigh";
        }
        return null;
      }

      case "compact": {
        // pi's compact() does not guard against empty messagesToSummarize — use findCutPoint
        // to pre-check and throw a clean error instead of generating a useless empty summary.
        const { findCutPoint, DEFAULT_COMPACTION_SETTINGS } = await loadPiCodingAgent();
        const pathEntries = this.inner.sessionManager.getBranch() as Array<{ type: string }>;
        const settings = { ...DEFAULT_COMPACTION_SETTINGS, ...this.inner.settingsManager.getCompactionSettings() };
        let prevCompactionIndex = -1;
        for (let i = pathEntries.length - 1; i >= 0; i--) {
          if (pathEntries[i].type === "compaction") { prevCompactionIndex = i; break; }
        }
        const boundaryStart = prevCompactionIndex + 1;
        const cutPoint = findCutPoint(pathEntries as never, boundaryStart, pathEntries.length, settings.keepRecentTokens);
        const historyEnd = cutPoint.isSplitTurn ? cutPoint.turnStartIndex : cutPoint.firstKeptEntryIndex;
        if (historyEnd <= boundaryStart) {
          throw new Error("Conversation too short to compact");
        }
        const result = await this.inner.compact(command.customInstructions as string | undefined);
        return result;
      }

      case "set_auto_compaction": {
        this.inner.setAutoCompactionEnabled(command.enabled as boolean);
        return null;
      }

      case "steer": {
        const run = this.activeRun ?? this.startRun(command, "steer");
        const steerImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        if (run.commandType === "steer") this.runInBackground(run, () => this.inner.steer(command.message as string, steerImages?.length ? steerImages : undefined));
        else await this.inner.steer(command.message as string, steerImages?.length ? steerImages : undefined);
        return { accepted: true, turnId: run.turnId };
      }

      case "follow_up": {
        const run = this.activeRun ?? this.startRun(command, "follow_up");
        const followImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        if (run.commandType === "follow_up") this.runInBackground(run, () => this.inner.followUp(command.message as string, followImages?.length ? followImages : undefined));
        else await this.inner.followUp(command.message as string, followImages?.length ? followImages : undefined);
        return { accepted: true, turnId: run.turnId };
      }

      case "get_tools": {
        const all: ToolInfo[] = this.inner.getAllTools();
        const active = new Set<string>(this.inner.getActiveToolNames());
        return all.map((t) => ({
          name: t.name,
          description: t.description,
          active: active.has(t.name),
        }));
      }

      case "set_tools": {
        this.inner.setActiveToolsByName(command.toolNames as string[]);
        return null;
      }

      case "abort_compaction": {
        this.inner.abortCompaction();
        return null;
      }

      case "set_auto_retry": {
        this.inner.setAutoRetryEnabled(command.enabled as boolean);
        return null;
      }

      default:
        throw new Error(`Unsupported command: ${type}`);
    }
  }

  destroy(): void {
    if (!this._alive) return;
    this._alive = false;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.abortTimer) clearTimeout(this.abortTimer);
    this.unsubscribe?.();
    this.onDestroyCallback?.();
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private handleInnerEvent(event: AgentEvent): void {
    const run = this.activeRun;
    if (run) {
      run.lastEventAt = Date.now();
      if (event.type === "agent_start") {
        run.phase = "waiting_model";
      } else if (event.type === "message_start" || event.type === "message_update") {
        run.phase = "streaming";
        if (!run.firstTokenAt && isAssistantEvent(event)) {
          run.firstTokenAt = run.lastEventAt;
          this.emitRunEvent("model_first_token", run);
        }
      } else if (event.type === "tool_execution_start") {
        run.phase = "running_tools";
      } else if (event.type === "agent_end") {
        this.finishRun(run, event.errorMessage ? "run_error" : "run_end", typeof event.errorMessage === "string" ? event.errorMessage : undefined);
      }
    }
    this.emit(run ? { ...event, turnId: run.turnId } : event);
  }

  private startRun(command: Record<string, unknown>, commandType: string): ActiveRunState {
    if (this.activeRun && this.activeRun.phase !== "ended" && this.activeRun.phase !== "error") {
      throw new Error(`ACTIVE_RUN_IN_PROGRESS: ${this.activeRun.turnId}`);
    }
    const now = Date.now();
    const run: ActiveRunState = {
      turnId: typeof command.turnId === "string" && command.turnId ? command.turnId : randomUUID(),
      ownerId: typeof command.ownerId === "string" ? command.ownerId : undefined,
      commandType,
      phase: "accepted",
      startedAt: now,
      lastEventAt: now,
    };
    this.activeRun = run;
    this.emitRunEvent("run_start", run);
    run.phase = "waiting_model";
    this.emitRunEvent("model_request_start", run);
    return run;
  }

  private runInBackground(run: ActiveRunState, execute: () => Promise<void>): void {
    execute()
      .then(() => {
        if (this.activeRun?.turnId === run.turnId) this.finishRun(run, "run_end");
      })
      .catch((error) => {
        if (this.activeRun?.turnId === run.turnId) this.finishRun(run, "run_error", error instanceof Error ? error.message : String(error));
      });
  }

  private finishRun(run: ActiveRunState, type: "run_end" | "run_error", errorMessage?: string): void {
    if (this.abortTimer) {
      clearTimeout(this.abortTimer);
      this.abortTimer = null;
    }
    run.phase = type === "run_end" ? "ended" : "error";
    run.lastEventAt = Date.now();
    this.emitRunEvent(type, run, errorMessage);
    if (this.activeRun?.turnId === run.turnId) this.activeRun = null;
  }

  private armAbortTimeout(run: ActiveRunState): void {
    if (this.abortTimer) clearTimeout(this.abortTimer);
    this.abortTimer = setTimeout(() => {
      if (this.activeRun?.turnId !== run.turnId) return;
      run.lastEventAt = Date.now();
      this.emitRunEvent("run_abort_timeout", run, "Abort requested but the underlying model task has not ended yet");
    }, ABORT_TIMEOUT_MS);
    this.abortTimer.unref?.();
  }

  private emitRunEvent(type: string, run: ActiveRunState, errorMessage?: string): void {
    const model = this.inner.model;
    const contextUsage = this.inner.getContextUsage();
    this.emit({
      type,
      turnId: run.turnId,
      ownerId: run.ownerId,
      sessionId: this.inner.sessionId,
      sessionFile: this.inner.sessionFile ?? "",
      commandType: run.commandType,
      phase: run.phase,
      startedAt: run.startedAt,
      lastEventAt: run.lastEventAt,
      abortRequestedAt: run.abortRequestedAt,
      durationMs: Date.now() - run.startedAt,
      model: model ? { id: model.id, provider: model.provider } : undefined,
      contextUsage: contextUsage
        ? { percent: contextUsage.percent, contextWindow: contextUsage.contextWindow, tokens: contextUsage.tokens }
        : null,
      errorCode: type === "run_abort_timeout" ? "ABORT_TIMEOUT" : type === "run_error" ? "RUN_ERROR" : undefined,
      errorMessage,
    });
  }
}

function isAssistantEvent(event: AgentEvent): boolean {
  const message = event.message as { role?: unknown } | undefined;
  return message?.role === "assistant";
}

// ============================================================================
// Session registry
// ============================================================================

declare global {
  var __piSessions: Map<string, AgentSessionWrapper> | undefined;
  var __piStartLocks: Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> | undefined;
}

function getRegistry(): Map<string, AgentSessionWrapper> {
  if (!globalThis.__piSessions) {
    globalThis.__piSessions = new Map();
    const cleanup = () => globalThis.__piSessions?.forEach((s) => s.destroy());
    process.once("exit", cleanup);
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
  }
  return globalThis.__piSessions;
}

function getLocks(): Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> {
  if (!globalThis.__piStartLocks) globalThis.__piStartLocks = new Map();
  return globalThis.__piStartLocks;
}

export function getRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  return getRegistry().get(sessionId);
}

/**
 * Get or create an AgentSession for the given session.
 * For new sessions (sessionFile === ""), pi generates its own id.
 * Pass toolNames to pre-configure active tools (empty array = all tools disabled).
 */
export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string,
  toolNames?: string[]
): Promise<{ session: AgentSessionWrapper; realSessionId: string }> {
  const registry = getRegistry();
  const locks = getLocks();

  const existing = registry.get(sessionId);
  if (existing?.isAlive()) return { session: existing, realSessionId: sessionId };

  const inflight = locks.get(sessionId);
  if (inflight) return inflight;

  const starting = (async () => {
    const { SessionManager, createAgentSession } = await loadPiCodingAgent();
    const agentDir = await getAgentDir();

    const sessionManager = sessionFile
      ? SessionManager.open(sessionFile, undefined)
      : SessionManager.create(cwd, undefined);

    // Determine which tools to pass based on requested toolNames.
    // Since v0.68.0, createAgentSession expects string[] tool names instead of Tool[] instances.
    // Pass all built-in coding tool names by default; for "all off", pass empty array.
    const allCodingToolNames = ["read", "bash", "edit", "write", "grep", "find", "ls"];
    let toolsOption: string[] | undefined;
    if (toolNames !== undefined) {
      toolsOption = toolNames.length === 0 ? [] : allCodingToolNames;
    }

    const { session: inner } = await createAgentSession({
      cwd,
      agentDir,
      sessionManager,
      ...(toolsOption !== undefined ? { tools: toolsOption } : {}),
    });

    // If specific tool names were requested (non-empty), narrow active tools now
    if (toolNames && toolNames.length > 0) {
      inner.setActiveToolsByName(toolNames);
    }

    // When all tools are disabled, clear the system prompt entirely.
    // pi's buildSystemPrompt always produces a non-empty prompt even with no tools;
    // the only way to truly clear it is to call agent.setSystemPrompt directly.
    if (toolNames?.length === 0) {
      inner.agent.state.systemPrompt = "";
    }

    const wrapper = new AgentSessionWrapper(inner);
    wrapper.start();

    const realSessionId = inner.sessionId as string;
    const realSessionFile = inner.sessionFile as string | undefined;
    if (realSessionFile) cacheSessionPath(realSessionId, realSessionFile);

    wrapper.onDestroy(() => registry.delete(realSessionId));
    registry.set(realSessionId, wrapper);

    return { session: wrapper, realSessionId };
  })().finally(() => locks.delete(sessionId));

  locks.set(sessionId, starting);
  return starting;
}
