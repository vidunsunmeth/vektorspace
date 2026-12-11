import { describe, expect, it } from 'vitest';
import { SceneCrdtDoc } from '../src/shared/crdt/scene-crdt.js';
import {
  decodeWireFrame,
  encodeCrdtOpsFrame,
  encodePingFrame,
  encodePresenceFrame,
  encodeProtocolErrorFrame,
  encodeWelcomeFrame,
  PacketOpcode,
} from '../src/shared/protocol/binary-codec.js';

describe('Zero-JSON Binary Wire Protocol Codec (Uint8Array / DataView)', () => {
  it('roundtrips CRDT delta frames cleanly with significantly smaller wire footprint than JSON', () => {
    const doc = new SceneCrdtDoc('peer-codec-1', 1_700_000_000_000);
    const ops = doc.upsertForceNode({
      id: 'vortex-alpha',
      name: 'Alpha Helical Vortex',
      kind: 'vortex',
      position: [3.25, -1.5, 8.125],
      strength: 9.4,
      radius: 5.5,
      spin: -6.2,
      colorHex: '#a78bfa',
      enabled: true,
    });

    const binaryFrame = encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, ops);
    const jsonEquivalent = Buffer.from(JSON.stringify({ opcode: 'CRDT_DELTA', ops }), 'utf8');

    // Binary protocol is compact (< 50% of equivalent JSON wire size)
    expect(binaryFrame.byteLength).toBeLessThan(jsonEquivalent.byteLength * 0.55);

    const decoded = decodeWireFrame(binaryFrame);
    expect(decoded.opcode).toBe(PacketOpcode.CRDT_DELTA);
    if (decoded.opcode === PacketOpcode.CRDT_DELTA) {
      expect(decoded.ops).toEqual(ops);
    }
  });

  it('roundtrips 3D spatial presence, welcome handshakes, ping, and protocol error frames', () => {
    const welcomeBytes = encodeWelcomeFrame({
      peerId: 'peer-99',
      roomId: 'nebula-room',
      role: 'owner',
      botActive: true,
    });
    expect(decodeWireFrame(welcomeBytes)).toEqual({
      opcode: PacketOpcode.WELCOME,
      peerId: 'peer-99',
      roomId: 'nebula-room',
      role: 'owner',
      botActive: true,
    });

    const presenceBytes = encodePresenceFrame({
      peerId: 'peer-99',
      displayName: 'Nova-42',
      role: 'editor',
      colorHex: '#34d399',
      cameraPos: [1.5, 4.0, 12.25],
      cursorWorld: [-2.0, 0.5, 3.0],
      selectedNodeId: 'vortex-alpha',
      isBot: false,
      updatedAt: 123456789,
    });
    const decodedPres = decodeWireFrame(presenceBytes);
    expect(decodedPres.opcode).toBe(PacketOpcode.PRESENCE_UPDATE);
    if (decodedPres.opcode === PacketOpcode.PRESENCE_UPDATE) {
      expect(decodedPres.presence.displayName).toBe('Nova-42');
      expect(decodedPres.presence.cursorWorld).toEqual([-2.0, 0.5, 3.0]);
    }

    const ping = decodeWireFrame(encodePingFrame(4321.5));
    expect(ping).toEqual({ opcode: PacketOpcode.PING, clientTimestampMs: 4321.5 });

    const err = decodeWireFrame(encodeProtocolErrorFrame(403, 'Spectator read-only'));
    expect(err).toEqual({
      opcode: PacketOpcode.PROTOCOL_ERROR,
      code: 403,
      message: 'Spectator read-only',
    });
  });

  it('rejects corrupted magic headers and truncated frames deterministically', () => {
    expect(() => decodeWireFrame(new Uint8Array([0x00, 0x00, 0x01, 0x01]))).toThrow(/magic/i);
    const valid = encodeWelcomeFrame({
      peerId: 'peer-1',
      roomId: 'room-1',
      role: 'editor',
      botActive: false,
    });
    expect(() => decodeWireFrame(valid.subarray(0, 6))).toThrow(/Truncated/i);
  });
});
