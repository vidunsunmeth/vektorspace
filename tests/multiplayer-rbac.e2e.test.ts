import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createVektorServer } from '../src/server/app.js';
import { CapabilityTokenService } from '../src/server/auth.js';
import { MultiplayerRoomHub } from '../src/server/room-hub.js';
import { SqliteRoomStore } from '../src/server/room-store.js';
import { SceneCrdtDoc } from '../src/shared/crdt/scene-crdt.js';
import {
  type DecodedWirePacket,
  decodeWireFrame,
  encodeCrdtOpsFrame,
  PacketOpcode,
} from '../src/shared/protocol/binary-codec.js';

class TestBinaryPeer {
  public readonly ws: WebSocket;
  public readonly doc: SceneCrdtDoc;
  public readonly packets: DecodedWirePacket[] = [];
  private readonly waiters: Array<(p: DecodedWirePacket) => boolean> = [];

  constructor(url: string, localId: string) {
    this.doc = new SceneCrdtDoc(localId);
    this.ws = new WebSocket(url);

    this.ws.on('message', (data) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const pkt = decodeWireFrame(bytes);
      if (pkt.opcode === PacketOpcode.CRDT_SNAPSHOT || pkt.opcode === PacketOpcode.CRDT_DELTA) {
        this.doc.applyOps(pkt.ops);
      }
      this.packets.push(pkt);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        if (this.waiters[i]!(pkt)) {
          this.waiters.splice(i, 1);
        }
      }
    });
  }

  public waitForPacket<T extends DecodedWirePacket>(
    predicate: (p: DecodedWirePacket) => p is T,
    timeoutMs = 4000,
  ): Promise<T> {
    const existing = this.packets.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for binary packet')), timeoutMs);
      this.waiters.push((pkt) => {
        if (predicate(pkt)) {
          clearTimeout(timer);
          resolve(pkt);
          return true;
        }
        return false;
      });
    });
  }

  public sendBinary(frame: Uint8Array): void {
    this.ws.send(frame, { binary: true });
  }

  public async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

describe('End-to-End Multiplayer Binary WebSocket Sync, SQLite Hydration & RBAC Security', () => {
  let store: SqliteRoomStore;
  let auth: CapabilityTokenService;
  let hub: MultiplayerRoomHub;
  let server: ReturnType<typeof createVektorServer>['server'];
  let httpBase: string;
  let wsBase: string;

  beforeAll(async () => {
    store = new SqliteRoomStore(':memory:');
    auth = new CapabilityTokenService('e2e-super-secret-hmac-signing-key-32b');
    hub = new MultiplayerRoomHub(store, auth);
    const created = createVektorServer({ store, auth, hub });
    server = created.server;

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    httpBase = `http://127.0.0.1:${port}`;
    wsBase = `ws://127.0.0.1:${port}/ws`;
  });

  afterAll(async () => {
    await hub.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  });

  it('synchronizes real-time 3D CRDT mutations across peers, rejects Spectator writes (403), and hydrates late joiners', async () => {
    // 1. Verify HTTP health & mint a signed read-only Spectator capability token
    const healthRes = await fetch(`${httpBase}/api/health`);
    expect(healthRes.status).toBe(200);

    const tokenRes = await fetch(`${httpBase}/api/rooms/studio-e2e/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'spectator', ttlHours: 2 }),
    });
    expect(tokenRes.status).toBe(200);
    const { token: spectatorToken } = (await tokenRes.json()) as { token: string };

    // 2. Connect Owner peer & Spectator peer simultaneously
    const ownerPeer = new TestBinaryPeer(`${wsBase}?room=studio-e2e&name=OwnerAlice`, 'alice-doc');
    const welcomeOwner = await ownerPeer.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.WELCOME }> =>
        p.opcode === PacketOpcode.WELCOME,
    );
    expect(welcomeOwner.role).toBe('owner');
    await ownerPeer.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.CRDT_SNAPSHOT }> =>
        p.opcode === PacketOpcode.CRDT_SNAPSHOT,
    );

    const spectatorPeer = new TestBinaryPeer(
      `${wsBase}?room=studio-e2e&token=${encodeURIComponent(spectatorToken)}&name=ViewerBob`,
      'bob-doc',
    );
    const welcomeSpec = await spectatorPeer.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.WELCOME }> =>
        p.opcode === PacketOpcode.WELCOME,
    );
    expect(welcomeSpec.role).toBe('spectator');
    await spectatorPeer.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.CRDT_SNAPSHOT }> =>
        p.opcode === PacketOpcode.CRDT_SNAPSHOT,
    );

    // 3. Owner spawns a new 3D Gravitational Attractor -> Spectator receives binary CRDT_DELTA live!
    const createOps = ownerPeer.doc.upsertForceNode({
      id: 'node-singularity-x',
      name: 'Singularity X',
      kind: 'attractor',
      position: [6.5, 3.0, -4.0],
      strength: 12.5,
      radius: 7.0,
      spin: 3.0,
      colorHex: '#fb923c',
      enabled: true,
    });
    ownerPeer.sendBinary(encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, createOps));

    await spectatorPeer.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.CRDT_DELTA }> =>
        p.opcode === PacketOpcode.CRDT_DELTA,
    );

    const specScene = spectatorPeer.doc.materialize();
    expect(specScene.nodes.some((n) => n.id === 'node-singularity-x')).toBe(true);

    // 4. Security check: Spectator tries to forge a CRDT_DELTA deleting `node-singularity-x` -> Server blocks with 403!
    const maliciousDoc = new SceneCrdtDoc('attacker-doc');
    const maliciousDelete = maliciousDoc.deleteForceNode('node-singularity-x');
    spectatorPeer.sendBinary(encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, maliciousDelete));

    const errPkt = await spectatorPeer.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.PROTOCOL_ERROR }> =>
        p.opcode === PacketOpcode.PROTOCOL_ERROR,
    );
    expect(errPkt.code).toBe(403);

    // 5. Late-joining 3rd Editor peer connects and hydrates the exact converged 3D scene snapshot!
    const lateEditor = new TestBinaryPeer(`${wsBase}?room=studio-e2e&name=LateCarol`, 'carol-doc');
    await lateEditor.waitForPacket(
      (p): p is Extract<DecodedWirePacket, { opcode: PacketOpcode.CRDT_SNAPSHOT }> =>
        p.opcode === PacketOpcode.CRDT_SNAPSHOT,
    );

    const lateScene = lateEditor.doc.materialize();
    expect(lateScene).toEqual(ownerPeer.doc.materialize());
    expect(lateScene.nodes.find((n) => n.id === 'node-singularity-x')?.position).toEqual([
      6.5, 3.0, -4.0,
    ]);

    await ownerPeer.close();
    await spectatorPeer.close();
    await lateEditor.close();
  });
});
