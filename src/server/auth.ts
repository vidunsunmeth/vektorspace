import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { RoomRole } from '../shared/types/scene.js';

export interface CapabilityClaims {
  roomId: string;
  role: RoomRole;
  exp: number;
}

const VALID_ROLES = new Set<RoomRole>(['owner', 'editor', 'spectator']);
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{2,48}$/;

export function sanitizeRoomId(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').trim();
  if (!ROOM_ID_PATTERN.test(cleaned)) {
    return 'nebula-main';
  }
  return cleaned;
}

/**
 * Stateless HMAC-SHA256 Room Capability Token Signer & Constant-Time Verifier.
 *
 * Format: `base64url(payloadJson).base64url(hmacSha256)`
 * Allows room Owners to mint scoped share links (`?room=xyz&token=...`) granting
 * either `editor` (read + CRDT write) or `spectator` (live 3D view + presence only) capabilities.
 */
export class CapabilityTokenService {
  private readonly secretKey: Buffer;

  constructor(secret?: string) {
    const raw = secret?.trim();
    if (raw && raw.length >= 16) {
      this.secretKey = Buffer.from(raw, 'utf8');
    } else {
      this.secretKey = randomBytes(32);
    }
  }

  public signToken(claims: CapabilityClaims): string {
    const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const sigB64 = createHmac('sha256', this.secretKey).update(payloadB64).digest('base64url');
    return `${payloadB64}.${sigB64}`;
  }

  public verifyToken(token: string, expectedRoomId: string, nowMs = Date.now()): CapabilityClaims | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, providedSigB64] = parts as [string, string];

    const expectedSig = createHmac('sha256', this.secretKey).update(payloadB64).digest();
    let providedSig: Buffer;
    try {
      providedSig = Buffer.from(providedSigB64, 'base64url');
    } catch {
      return null;
    }

    if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<CapabilityClaims>;
      if (
        typeof parsed.roomId !== 'string' ||
        parsed.roomId !== expectedRoomId ||
        typeof parsed.role !== 'string' ||
        !VALID_ROLES.has(parsed.role as RoomRole) ||
        typeof parsed.exp !== 'number' ||
        parsed.exp < nowMs
      ) {
        return null;
      }
      return {
        roomId: parsed.roomId,
        role: parsed.role as RoomRole,
        exp: parsed.exp,
      };
    } catch {
      return null;
    }
  }
}
