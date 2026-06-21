import type { BridgeAgentEvent } from "./protocol";
import { getBridgePersistentStore } from "./persistent-store";

type BridgeEventListener = (event: BridgeAgentEvent["event"]) => void;

export class BridgeEventBus {
  private readonly listenersBySession = new Map<string, Set<BridgeEventListener>>();
  private readonly seenJournalIds = new Set<string>();
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private journalOffset = getBridgePersistentStore().eventJournalSize();

  constructor() {
    this.pollTimer = setInterval(() => this.pollJournal(), 1000);
    this.pollTimer.unref?.();
  }

  subscribe(sessionId: string, listener: BridgeEventListener): () => void {
    const listeners = this.listenersBySession.get(sessionId) ?? new Set<BridgeEventListener>();
    listeners.add(listener);
    this.listenersBySession.set(sessionId, listeners);

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listenersBySession.delete(sessionId);
      }
    };
  }

  publish(message: BridgeAgentEvent): void {
    const journalId = getBridgePersistentStore().appendEvent(message);
    this.seenJournalIds.add(journalId);
    this.publishLocal(message);
  }

  private publishLocal(message: BridgeAgentEvent): void {
    const listeners = this.listenersBySession.get(message.sessionId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      listener(message.event);
    }
  }

  private pollJournal(): void {
    if (this.listenerCount() === 0) {
      this.journalOffset = getBridgePersistentStore().eventJournalSize();
      return;
    }

    const { events, nextOffset } = getBridgePersistentStore().readEventsSince(this.journalOffset);
    this.journalOffset = nextOffset;
    for (const message of events) {
      if (!message.journalId || this.seenJournalIds.has(message.journalId)) continue;
      this.seenJournalIds.add(message.journalId);
      this.publishLocal(message);
    }
  }

  listenerCount(sessionId?: string): number {
    if (sessionId) return this.listenersBySession.get(sessionId)?.size ?? 0;
    let total = 0;
    for (const listeners of this.listenersBySession.values()) total += listeners.size;
    return total;
  }
}
