import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "crypto";
import { getBridgePersistentStore, type PersistedWorkerSecret } from "./persistent-store";

export interface WorkerPairingToken {
  token: string;
  expiresAt: number;
}

export interface WorkerTokenValidation {
  ok: boolean;
  workerId?: string;
  workerSecret?: string;
}

class BridgeWorkerAuthStore {
  private readonly pairingTokens = new Map<string, number>();
  private readonly workerSecrets = new Map<string, { workerId: string; secret: string }>();

  constructor() {
    for (const persisted of getBridgePersistentStore().readWorkerSecrets()) {
      const secret = decryptSecret(persisted.encryptedSecret);
      if (secret) this.workerSecrets.set(persisted.tokenHash, { workerId: persisted.workerId, secret });
    }
  }

  createPairingToken(ttlMs = 10 * 60 * 1000): WorkerPairingToken {
    const token = `pair_${randomUUID()}`;
    const expiresAt = Date.now() + ttlMs;
    this.pairingTokens.set(token, expiresAt);
    return { token, expiresAt };
  }

  validate(token: string): WorkerTokenValidation {
    const tokenHash = hashSecret(token);
    const secretRecord = this.workerSecrets.get(tokenHash);
    if (secretRecord) return { ok: true, workerId: secretRecord.workerId || undefined, workerSecret: secretRecord.secret };

    const expiresAt = this.pairingTokens.get(token);
    if (!expiresAt) return { ok: false };
    this.pairingTokens.delete(token);
    if (Date.now() > expiresAt) return { ok: false };

    const workerSecret = `worker_${randomBytes(32).toString("base64url")}`;
    this.workerSecrets.set(hashSecret(workerSecret), { workerId: "", secret: workerSecret });
    this.persist();
    return { ok: true, workerSecret };
  }

  validateWorkerSecret(token: string): boolean {
    return this.workerSecrets.has(hashSecret(token));
  }

  bindSecret(workerSecret: string, workerId: string): void {
    const tokenHash = hashSecret(workerSecret);
    const record = this.workerSecrets.get(tokenHash);
    if (record) {
      record.workerId = workerId;
      this.persist();
    }
  }

  revokeWorker(workerId: string): void {
    for (const [tokenHash, record] of this.workerSecrets.entries()) {
      if (record.workerId === workerId) this.workerSecrets.delete(tokenHash);
    }
    this.persist();
  }

  private persist(): void {
    const now = Date.now();
    const persisted: PersistedWorkerSecret[] = [...this.workerSecrets.entries()].map(([tokenHash, record]) => ({
      tokenHash,
      workerId: record.workerId,
      encryptedSecret: encryptSecret(record.secret),
      createdAt: now,
      updatedAt: now,
    }));
    getBridgePersistentStore().writeWorkerSecrets(persisted);
  }
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function encryptionKey(): Buffer {
  const source = process.env.PI_BRIDGE_SECRET_KEY ?? `${process.env.USER ?? "pi-web"}:${process.cwd()}`;
  return createHash("sha256").update(source).digest();
}

function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function decryptSecret(value: string): string | null {
  try {
    const [ivRaw, tagRaw, encryptedRaw] = value.split(".");
    if (!ivRaw || !tagRaw || !encryptedRaw) return null;
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivRaw, "base64url"));
    decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedRaw, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

declare global {
  var __piBridgeWorkerAuthStore: BridgeWorkerAuthStore | undefined;
}

export function getBridgeWorkerAuthStore(): BridgeWorkerAuthStore {
  if (!globalThis.__piBridgeWorkerAuthStore) {
    globalThis.__piBridgeWorkerAuthStore = new BridgeWorkerAuthStore();
  }
  return globalThis.__piBridgeWorkerAuthStore;
}
