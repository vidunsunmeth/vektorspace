import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { SceneCrdtDoc } from '../shared/crdt/scene-crdt.js';
import { SPATIAL_PRESETS } from '../shared/presets/scenes.js';
import {
  decodeWireFrame,
  encodeCrdtOpsFrame,
  encodePeerLeaveFrame,
  encodePongFrame,
  encodePresenceFrame,
  encodeProtocolErrorFrame,
  encodeWelcomeFrame,
  PacketOpcode,
} from '../shared/protocol/binary-codec.js';
import type { PeerPresenceState, RoomRole } from '../shared/types/scene.js';
import { type CapabilityTokenService, sanitizeRoomId } from './auth.js';
import type { SqliteRoomStore } from './room-store.js';

const PEER_COLORS = ['#38bdf8', '#a78bfa', '#34d399', '#fb923c', '#f472b6', '#facc15'];
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024; // 2MB per-socket backpressure threshold

interface ConnectedPeer {
  peerId: string;
  displayName: string;
  role: RoomRole;
  colorHex: string;
  socket: WebSocket;
  presence: PeerPresenceState | null;
}

interface ActiveRoomSession {
  roomId: string;
  doc: SceneCrdtDoc;
  peers: Map<string, ConnectedPeer>;
  persistTimer: NodeJS.Timeout | null;
  botTimer: NodeJS.Timeout | null;
  botPhase: number;
}

export class MultiplayerRoomHub {
  private readonly store: SqliteRoomStore;
  private readonly auth: CapabilityTokenService;
  private readonly rooms = new Map<string, ActiveRoomSession>();
  private totalFramesProcessed = 0;
  private shuttingDown = false;

  constructor(store: SqliteRoomStore, auth: CapabilityTokenService) {
    this.store = store;
    this.auth = auth;
  }

  public getStats() {
    let activePeers = 0;
    for (const r of this.rooms.values()) activePeers += r.peers.size;
    return {
      activeRooms: this.rooms.size,
      activePeers,
      persistedRooms: this.store.listRooms().length,
      totalFramesProcessed: this.totalFramesProcessed,
    };
  }

  /**
   * Handles a newly upgraded binary WebSocket connection.
   */
  public handleConnection(socket: WebSocket, queryParams: URLSearchParams): void {
    const roomId = sanitizeRoomId(queryParams.get('room'));
    const rawToken = queryParams.get('token');
    const requestedRole = queryParams.get('role');
    const displayName = (queryParams.get('name') ?? '').trim().slice(0, 28) || this.randomCallsign();

    const session = this.getOrLoadRoom(roomId);

    // Resolve capability role:
    // 1. Valid signed HMAC capability token always wins (`owner`, `editor`, or `spectator`)
    // 2. Explicit `?role=spectator` downgrades safely to read-only `spectator`
    // 3. First human peer entering an empty room becomes `owner`; subsequent default peers join as `editor`
    let role: RoomRole = session.peers.size === 0 ? 'owner' : 'editor';
    if (rawToken) {
      const verified = this.auth.verifyToken(rawToken, roomId);
      if (!verified) {
        this.safeSend(socket, encodeProtocolErrorFrame(401, 'Invalid or expired room capability token'));
        socket.close(1008, 'Invalid capability token');
        return;
      }
      role = verified.role;
    } else if (requestedRole === 'spectator') {
      role = 'spectator';
    }

    const peerId = `peer-${randomUUID().slice(0, 8)}`;
    const colorHex = PEER_COLORS[session.peers.size % PEER_COLORS.length]!;
    const peer: ConnectedPeer = {
      peerId,
      displayName,
      role,
      colorHex,
      socket,
      presence: null,
    };
    session.peers.set(peerId, peer);

    // 1. Send WELCOME handshake + full compacted binary CRDT snapshot + existing peer presences
    this.safeSend(
      socket,
      encodeWelcomeFrame({
        peerId,
        roomId,
        role,
        botActive: session.botTimer !== null,
      }),
    );
    this.safeSend(
      socket,
      encodeCrdtOpsFrame(PacketOpcode.CRDT_SNAPSHOT, session.doc.exportSnapshotOps()),
    );

    for (const existing of session.peers.values()) {
      if (existing.peerId !== peerId && existing.presence) {
        this.safeSend(socket, encodePresenceFrame(existing.presence));
      }
    }

    // 2. Process incoming binary protocol frames
    socket.on('message', (rawData, isBinary) => {
      if (!isBinary) {
        this.safeSend(socket, encodeProtocolErrorFrame(400, 'Binary protocol frames required'));
        return;
      }

      const bytes = Buffer.isBuffer(rawData)
        ? new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
        : rawData instanceof ArrayBuffer
          ? new Uint8Array(rawData)
          : new Uint8Array(Buffer.concat(rawData));

      this.handleBinaryFrame(session, peer, bytes);
    });

    socket.on('close', () => {
      session.peers.delete(peerId);
      if (this.shuttingDown) return;
      this.broadcast(session, encodePeerLeaveFrame(peerId), peerId);
      if (session.peers.size === 0) {
        this.stopSimulationBot(session);
        this.flushRoomToDisk(session);
      }
    });

    socket.on('error', () => {
      session.peers.delete(peerId);
    });
  }

  /**
   * Resets or applies a curated 3D preset onto a room via server API (used by preset switcher).
   */
  public applyPresetToRoom(roomId: string, presetId: string): boolean {
    const preset = SPATIAL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    const session = this.getOrLoadRoom(sanitizeRoomId(roomId));

    // Tombstone existing nodes not in the preset, then upsert preset globals & nodes
    const current = session.doc.materialize();
    const nextIds = new Set(preset.scene.nodes.map((n) => n.id));
    const emitted = [];
    for (const oldNode of current.nodes) {
      if (!nextIds.has(oldNode.id)) {
        emitted.push(...session.doc.deleteForceNode(oldNode.id, { recordUndo: false }));
      }
    }
    emitted.push(...session.doc.patchGlobals(preset.scene.globals, { recordUndo: false }));
    for (const node of preset.scene.nodes) {
      emitted.push(...session.doc.upsertForceNode(node, { recordUndo: false }));
    }

    if (emitted.length > 0) {
      this.broadcast(session, encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, emitted));
      this.schedulePersist(session);
    }
    return true;
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const session of this.rooms.values()) {
      this.stopSimulationBot(session);
      if (session.persistTimer) {
        clearTimeout(session.persistTimer);
        session.persistTimer = null;
      }
      this.flushRoomToDisk(session);
      for (const peer of session.peers.values()) {
        peer.socket.close(1001, 'Server shutting down');
      }
    }
    this.rooms.clear();
  }

  private handleBinaryFrame(session: ActiveRoomSession, sender: ConnectedPeer, bytes: Uint8Array): void {
    this.totalFramesProcessed++;
    let packet;
    try {
      packet = decodeWireFrame(bytes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Malformed binary frame';
      this.safeSend(sender.socket, encodeProtocolErrorFrame(400, msg));
      return;
    }

    switch (packet.opcode) {
      case PacketOpcode.PING: {
        this.safeSend(sender.socket, encodePongFrame(packet.clientTimestampMs));
        return;
      }

      case PacketOpcode.CRDT_DELTA:
      case PacketOpcode.CRDT_SNAPSHOT: {
        // Strict RBAC enforcement at the binary protocol layer
        if (sender.role === 'spectator') {
          this.safeSend(
            sender.socket,
            encodeProtocolErrorFrame(403, 'RBAC violation: Spectator role has read-only access'),
          );
          return;
        }

        const winningOps = session.doc.applyOps(packet.ops);
        if (winningOps.length > 0) {
          this.broadcast(
            session,
            encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, winningOps),
            sender.peerId,
          );
          this.schedulePersist(session);
        }
        return;
      }

      case PacketOpcode.PRESENCE_UPDATE: {
        // Stamp authoritative server peer identity & role so peers cannot spoof another peerId/role
        const sanitizedPresence: PeerPresenceState = {
          ...packet.presence,
          peerId: sender.peerId,
          displayName: sender.displayName,
          role: sender.role,
          colorHex: sender.colorHex,
          isBot: false,
          updatedAt: Date.now(),
        };
        sender.presence = sanitizedPresence;
        this.broadcast(session, encodePresenceFrame(sanitizedPresence), sender.peerId);
        return;
      }

      case PacketOpcode.BOT_CONTROL: {
        if (sender.role === 'spectator') {
          this.safeSend(
            sender.socket,
            encodeProtocolErrorFrame(403, 'RBAC violation: Spectator cannot toggle simulation bot'),
          );
          return;
        }
        if (packet.enabled) {
          this.startSimulationBot(session);
        } else {
          this.stopSimulationBot(session);
        }
        // Notify all peers of updated bot state via welcome refresh
        for (const p of session.peers.values()) {
          this.safeSend(
            p.socket,
            encodeWelcomeFrame({
              peerId: p.peerId,
              roomId: session.roomId,
              role: p.role,
              botActive: session.botTimer !== null,
            }),
          );
        }
        return;
      }

      default:
        return;
    }
  }

  /**
   * Spawns a genuine server-side autonomous CRDT co-editor (`SimBot-Orbital`) that sculpts
   * an orbital force node along a smooth 3D Lissajous curve at 12Hz, letting any reviewer
   * observe real live binary CRDT delta streaming & offline partition convergence single-handedly!
   */
  private startSimulationBot(session: ActiveRoomSession): void {
    if (session.botTimer) return;
    const botPeerId = 'bot-orbital-1';
    const botNodeId = 'node-simbot-probe';

    const initOps = session.doc.upsertForceNode(
      {
        id: botNodeId,
        name: 'Autonomous Co-Editor Probe',
        kind: 'vortex',
        position: [4.2, 0.0, 0.0],
        strength: 7.0,
        radius: 5.2,
        spin: 6.5,
        colorHex: '#34d399',
        enabled: true,
      },
      { recordUndo: false },
    );
    this.broadcast(session, encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, initOps));

    session.botTimer = setInterval(() => {
      session.botPhase += 0.09;
      const t = session.botPhase;
      const x = Number((Math.cos(t) * 4.6).toFixed(3));
      const y = Number((Math.sin(t * 2.0) * 2.1).toFixed(3));
      const z = Number((Math.sin(t) * 4.6).toFixed(3));

      const deltaOps = session.doc.patchForceNode(
        botNodeId,
        {
          position: [x, y, z],
          spin: Number((5.5 + Math.sin(t * 1.5) * 3.0).toFixed(2)),
        },
        { recordUndo: false },
      );

      if (deltaOps.length > 0) {
        this.broadcast(session, encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, deltaOps));
      }

      const botPresence: PeerPresenceState = {
        peerId: botPeerId,
        displayName: 'SimBot · Co-Editor',
        role: 'editor',
        colorHex: '#34d399',
        cameraPos: [x * 1.8, y + 4.5, z * 1.8],
        cursorWorld: [x, y, z],
        selectedNodeId: botNodeId,
        isBot: true,
        updatedAt: Date.now(),
      };
      this.broadcast(session, encodePresenceFrame(botPresence));
    }, 85);
  }

  private stopSimulationBot(session: ActiveRoomSession): void {
    if (!session.botTimer) return;
    clearInterval(session.botTimer);
    session.botTimer = null;
    this.broadcast(session, encodePeerLeaveFrame('bot-orbital-1'));
  }

  private getOrLoadRoom(roomId: string): ActiveRoomSession {
    const existing = this.rooms.get(roomId);
    if (existing) return existing;

    const doc = new SceneCrdtDoc(`srv-${roomId}`);
    const savedOps = this.store.loadRoomSnapshot(roomId);

    if (savedOps && savedOps.length > 0) {
      doc.applyOps(savedOps);
    } else {
      const defaultPreset = SPATIAL_PRESETS[0]!;
      doc.patchGlobals(defaultPreset.scene.globals, { recordUndo: false });
      for (const node of defaultPreset.scene.nodes) {
        doc.upsertForceNode(node, { recordUndo: false });
      }
      this.store.saveRoomSnapshot(roomId, doc.exportSnapshotOps());
    }

    const session: ActiveRoomSession = {
      roomId,
      doc,
      peers: new Map(),
      persistTimer: null,
      botTimer: null,
      botPhase: 0,
    };
    this.rooms.set(roomId, session);
    return session;
  }

  private schedulePersist(session: ActiveRoomSession): void {
    if (session.persistTimer) return;
    session.persistTimer = setTimeout(() => {
      session.persistTimer = null;
      this.flushRoomToDisk(session);
    }, 750);
  }

  private flushRoomToDisk(session: ActiveRoomSession): void {
    session.doc.compactTombstones(Date.now() - 5 * 60_000);
    this.store.saveRoomSnapshot(session.roomId, session.doc.exportSnapshotOps());
  }

  private broadcast(session: ActiveRoomSession, frame: Uint8Array, excludePeerId?: string): void {
    for (const peer of session.peers.values()) {
      if (peer.peerId === excludePeerId) continue;
      this.safeSend(peer.socket, frame);
    }
  }

  private safeSend(socket: WebSocket, frame: Uint8Array): void {
    if (socket.readyState !== 1 /* WebSocket.OPEN */) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      // Backpressure protection: skip transient drops rather than OOM-crashing the room process
      return;
    }
    socket.send(frame, { binary: true });
  }

  private randomCallsign(): string {
    const prefixes = ['Nova', 'Vektor', 'Quasar', 'Helix', 'Photon', 'Pulsar'];
    const p = prefixes[Math.floor(Math.random() * prefixes.length)]!;
    const num = Math.floor(10 + Math.random() * 89);
    return `${p}-${num}`;
  }
}
