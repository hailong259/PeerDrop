import type { BatchOfferPermit } from '../pairing/session-types';
import { isUuid } from './protocol-validation';

export interface PermitIdentity {
  sessionId: string;
  localActorId: string;
  remoteActorId: string;
}

export const PERMIT_CLOCK_SKEW_TOLERANCE_MS = 120_000;

export function validBatchPermit(
  permit: BatchOfferPermit,
  identity: PermitIdentity,
  batchId: string,
  outgoing: boolean,
  now: number
) {
  return (
    !!permit &&
    isUuid(permit.permitId) &&
    isUuid(permit.batchId) &&
    permit.batchId === batchId &&
    permit.sessionId === identity.sessionId &&
    permit.senderId === (outgoing ? identity.localActorId : identity.remoteActorId) &&
    permit.receiverId === (outgoing ? identity.remoteActorId : identity.localActorId) &&
    Number.isFinite(Date.parse(permit.expiresAt)) &&
    Date.parse(permit.expiresAt) > now - PERMIT_CLOCK_SKEW_TOLERANCE_MS
  );
}

export class BatchPermitCache {
  private readonly waiting = new Map<string, { batchId: string; expiresAt: number }>();
  private readonly used = new Map<string, number>();

  constructor(
    private readonly identity: PermitIdentity,
    private readonly now: () => number = Date.now
  ) {}

  put(permit: BatchOfferPermit): boolean {
    const now = this.prune();
    if (
      !validBatchPermit(permit, this.identity, permit?.batchId, false, now) ||
      this.used.has(permit.permitId)
    )
      return false;
    const cached = this.waiting.get(permit.permitId);
    if (cached) return cached.batchId === permit.batchId;
    if (this.waiting.size >= 2) return false;
    this.waiting.set(permit.permitId, {
      batchId: permit.batchId,
      expiresAt: Math.max(Date.parse(permit.expiresAt), now + 10_000)
    });
    return true;
  }

  consume(permitId: string, batchId: string): boolean {
    this.prune();
    const permit = this.waiting.get(permitId);
    if (!permit || permit.batchId !== batchId || this.used.size >= 64) return false;
    this.waiting.delete(permitId);
    this.used.set(permitId, permit.expiresAt);
    return true;
  }

  revoke(permitId: string) {
    const now = this.prune();
    this.waiting.delete(permitId);
    if (this.used.size < 64) this.used.set(permitId, now + 10_000);
  }

  clear() {
    this.waiting.clear();
    this.used.clear();
  }

  private prune() {
    const now = this.now();
    for (const [id, permit] of this.waiting) if (permit.expiresAt <= now) this.waiting.delete(id);
    for (const [id, deadline] of this.used) if (deadline <= now) this.used.delete(id);
    return now;
  }
}
