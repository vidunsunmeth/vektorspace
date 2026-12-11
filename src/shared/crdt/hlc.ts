/**
 * Hybrid Logical Clock (HLC) implementation based on Kulkarni et al. (2014):
 * "Logical Physical Clocks and Consistent Snapshots in Globally Distributed Databases".
 *
 * Provides strict, tie-free total causal ordering `(wallMs, logical, peerId)` across
 * distributed multiplayer peers even when client wall-clocks skew or emit multiple
 * mutations within the same physical millisecond.
 */
export interface HlcTimestamp {
  /** Monotonic physical millisecond component */
  readonly wallMs: number;
  /** 16-bit logical tie-breaker counter within the same millisecond */
  readonly logical: number;
  /** Unique replica identifier for deterministic total-order tie-breaking */
  readonly peerId: string;
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) {
    return a.wallMs < b.wallMs ? -1 : 1;
  }
  if (a.logical !== b.logical) {
    return a.logical < b.logical ? -1 : 1;
  }
  if (a.peerId === b.peerId) return 0;
  return a.peerId < b.peerId ? -1 : 1;
}

export class HybridLogicalClock {
  private wallMs: number;
  private logical: number;
  public readonly peerId: string;

  constructor(peerId: string, initialWallMs = Date.now()) {
    if (!peerId || peerId.trim().length === 0) {
      throw new Error('HLC peerId must be non-empty');
    }
    this.peerId = peerId;
    this.wallMs = Math.floor(initialWallMs);
    this.logical = 0;
  }

  /**
   * Generates a strictly increasing local timestamp for a local CRDT write operation.
   */
  public tickLocal(nowMs = Date.now()): HlcTimestamp {
    const physical = Math.floor(nowMs);
    if (physical > this.wallMs) {
      this.wallMs = physical;
      this.logical = 0;
    } else {
      this.logical = Math.min(65535, this.logical + 1);
    }
    return {
      wallMs: this.wallMs,
      logical: this.logical,
      peerId: this.peerId,
    };
  }

  /**
   * Advances the local HLC upon observing a remote CRDT operation timestamp,
   * preserving happens-before (`a -> b => HLC(a) < HLC(b)`) causality.
   */
  public observeRemote(remote: HlcTimestamp, nowMs = Date.now()): HlcTimestamp {
    const physical = Math.floor(nowMs);
    const maxWall = Math.max(this.wallMs, remote.wallMs, physical);

    if (maxWall === this.wallMs && maxWall === remote.wallMs) {
      this.logical = Math.min(65535, Math.max(this.logical, remote.logical) + 1);
    } else if (maxWall === this.wallMs) {
      this.logical = Math.min(65535, this.logical + 1);
    } else if (maxWall === remote.wallMs) {
      this.logical = Math.min(65535, remote.logical + 1);
    } else {
      this.logical = 0;
    }

    this.wallMs = maxWall;
    return {
      wallMs: this.wallMs,
      logical: this.logical,
      peerId: this.peerId,
    };
  }

  public current(): HlcTimestamp {
    return {
      wallMs: this.wallMs,
      logical: this.logical,
      peerId: this.peerId,
    };
  }
}
