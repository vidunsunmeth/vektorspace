import { type CrdtRegisterOp, SceneCrdtDoc } from '@shared/crdt/scene-crdt.js';
import { SPATIAL_PRESETS } from '@shared/presets/scenes.js';
import {
  decodeWireFrame,
  encodeBotControlFrame,
  encodeCrdtOpsFrame,
  encodePingFrame,
  encodePresenceFrame,
  PacketOpcode,
} from '@shared/protocol/binary-codec.js';
import type {
  GlobalShaderParams,
  PeerPresenceState,
  RoomRole,
  SpatialForceNode,
  SpatialSceneState,
  Vec3,
} from '@shared/types/scene.js';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface NetworkTelemetry {
  connected: boolean;
  peerId: string;
  roomId: string;
  role: RoomRole;
  rttMs: number;
  wireBytesPerSec: number;
  partitioned: boolean;
  queuedOutOps: number;
  queuedInOps: number;
  botActive: boolean;
  lastError: string | null;
}

function buildInitialDefaultScene(): SpatialSceneState {
  return SPATIAL_PRESETS[0]!.scene;
}

export function useMultiplayerRoom() {
  const urlParams = new URLSearchParams(window.location.search);
  const initialRoom = urlParams.get('room') || 'nebula-main';
  const initialToken = urlParams.get('token') || '';
  const initialRoleParam = urlParams.get('role') || '';

  const docRef = useRef<SceneCrdtDoc>(
    new SceneCrdtDoc(`client-${Math.random().toString(36).slice(2, 9)}`),
  );
  const wsRef = useRef<WebSocket | null>(null);

  // Simulated Network Partition queues (for the Distributed CRDT Chaos Lab!)
  const partitionedRef = useRef<boolean>(false);
  const outboundOpQueueRef = useRef<CrdtRegisterOp[]>([]);
  const inboundFrameQueueRef = useRef<Uint8Array[]>([]);
  const byteCounterRef = useRef<number>(0);

  const [scene, setScene] = useState<SpatialSceneState>(buildInitialDefaultScene);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [peers, setPeers] = useState<Map<string, PeerPresenceState>>(new Map());
  const [net, setNet] = useState<NetworkTelemetry>({
    connected: false,
    peerId: docRef.current.clock.peerId,
    roomId: initialRoom,
    role: 'editor',
    rttMs: 0,
    wireBytesPerSec: 0,
    partitioned: false,
    queuedOutOps: 0,
    queuedInOps: 0,
    botActive: false,
    lastError: null,
  });

  const refreshMaterializedScene = useCallback(() => {
    const doc = docRef.current;
    setScene(doc.materialize());
    setCanUndo(doc.canUndo());
    setCanRedo(doc.canRedo());
  }, []);

  const processDecodedFrame = useCallback(
    (bytes: Uint8Array) => {
      const packet = decodeWireFrame(bytes);

      switch (packet.opcode) {
        case PacketOpcode.WELCOME: {
          setNet((prev) => ({
            ...prev,
            connected: true,
            peerId: packet.peerId,
            roomId: packet.roomId,
            role: packet.role,
            botActive: packet.botActive,
          }));
          break;
        }

        case PacketOpcode.CRDT_SNAPSHOT:
        case PacketOpcode.CRDT_DELTA: {
          const changed = docRef.current.applyOps(packet.ops);
          if (changed.length > 0 || packet.opcode === PacketOpcode.CRDT_SNAPSHOT) {
            refreshMaterializedScene();
          }
          break;
        }

        case PacketOpcode.PRESENCE_UPDATE: {
          setPeers((prev) => {
            const next = new Map(prev);
            next.set(packet.presence.peerId, packet.presence);
            return next;
          });
          break;
        }

        case PacketOpcode.PEER_LEAVE: {
          setPeers((prev) => {
            if (!prev.has(packet.peerId)) return prev;
            const next = new Map(prev);
            next.delete(packet.peerId);
            return next;
          });
          break;
        }

        case PacketOpcode.PONG: {
          const rtt = Math.max(0.5, Math.round((performance.now() - packet.clientTimestampMs) * 10) / 10);
          setNet((prev) => ({ ...prev, rttMs: rtt }));
          break;
        }

        case PacketOpcode.PROTOCOL_ERROR: {
          setNet((prev) => ({
            ...prev,
            lastError: `[${packet.code}] ${packet.message}`,
          }));
          break;
        }
      }
    },
    [refreshMaterializedScene],
  );

  // Establish binary WebSocket session + RTT ping + wire throughput sampler
  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({ room: initialRoom });
    if (initialToken) qs.set('token', initialToken);
    if (initialRoleParam) qs.set('role', initialRoleParam);

    const wsUrl = `${proto}//${window.location.host}/ws?${qs.toString()}`;
    let cancelled = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        setNet((prev) => ({ ...prev, connected: true, lastError: null }));
        ws.send(encodePingFrame(performance.now()));
      };

      ws.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        const bytes = new Uint8Array(ev.data);
        byteCounterRef.current += bytes.byteLength;

        if (partitionedRef.current) {
          // Hold remote CRDT mutations & presences in inbound partition buffer!
          const peekOpcode = bytes[3];
          if (peekOpcode === PacketOpcode.CRDT_DELTA || peekOpcode === PacketOpcode.PRESENCE_UPDATE) {
            inboundFrameQueueRef.current.push(bytes);
            if (peekOpcode === PacketOpcode.CRDT_DELTA) {
              setNet((prev) => ({ ...prev, queuedInOps: prev.queuedInOps + 1 }));
            }
            return;
          }
        }
        processDecodedFrame(bytes);
      };

      ws.onclose = () => {
        setNet((prev) => ({ ...prev, connected: false }));
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 1800);
        }
      };
    };

    connect();

    const telemetryInterval = window.setInterval(() => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const pingFrame = encodePingFrame(performance.now());
        byteCounterRef.current += pingFrame.byteLength;
        ws.send(pingFrame);
      }

      const bps = byteCounterRef.current;
      byteCounterRef.current = 0;
      setNet((prev) => ({ ...prev, wireBytesPerSec: bps }));
    }, 1000);

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(telemetryInterval);
      wsRef.current?.close();
    };
  }, [initialRoleParam, initialRoom, initialToken, processDecodedFrame]);

  const dispatchLocalOps = useCallback(
    (ops: CrdtRegisterOp[]) => {
      if (ops.length === 0) return;
      refreshMaterializedScene();

      if (partitionedRef.current) {
        outboundOpQueueRef.current.push(...ops);
        setNet((prev) => ({ ...prev, queuedOutOps: outboundOpQueueRef.current.length }));
        return;
      }

      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const frame = encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, ops);
        byteCounterRef.current += frame.byteLength;
        ws.send(frame);
      }
    },
    [refreshMaterializedScene],
  );

  /**
   * Toggles Simulated Network Partition On/Off.
   * When healed (`false`), flushes both inbound remote frames and outbound local CRDT delta registers,
   * demonstrating mathematical join-semilattice convergence live!
   */
  const togglePartition = useCallback(() => {
    const nextState = !partitionedRef.current;
    partitionedRef.current = nextState;

    if (!nextState) {
      // 1. Replay buffered remote frames into local HLC CRDT
      const inbound = inboundFrameQueueRef.current.splice(0);
      for (const frame of inbound) {
        processDecodedFrame(frame);
      }

      // 2. Flush queued local CRDT deltas over binary WebSocket
      const outbound = outboundOpQueueRef.current.splice(0);
      const ws = wsRef.current;
      if (outbound.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
        const frame = encodeCrdtOpsFrame(PacketOpcode.CRDT_DELTA, outbound);
        byteCounterRef.current += frame.byteLength;
        ws.send(frame);
      }
      refreshMaterializedScene();
    }

    setNet((prev) => ({
      ...prev,
      partitioned: nextState,
      queuedOutOps: outboundOpQueueRef.current.length,
      queuedInOps: 0,
    }));
  }, [processDecodedFrame, refreshMaterializedScene]);

  const upsertNode = useCallback(
    (node: SpatialForceNode, recordUndo = true) => {
      if (net.role === 'spectator') {
        setNet((p) => ({ ...p, lastError: 'Spectator role is read-only' }));
        return;
      }
      const ops = docRef.current.upsertForceNode(node, { recordUndo });
      dispatchLocalOps(ops);
    },
    [dispatchLocalOps, net.role],
  );

  const patchNode = useCallback(
    (nodeId: string, patch: Partial<Omit<SpatialForceNode, 'id'>>, recordUndo = true) => {
      if (net.role === 'spectator') return;
      const ops = docRef.current.patchForceNode(nodeId, patch, { recordUndo });
      dispatchLocalOps(ops);
    },
    [dispatchLocalOps, net.role],
  );

  const deleteNode = useCallback(
    (nodeId: string) => {
      if (net.role === 'spectator') return;
      const ops = docRef.current.deleteForceNode(nodeId, { recordUndo: true });
      dispatchLocalOps(ops);
    },
    [dispatchLocalOps, net.role],
  );

  const patchGlobals = useCallback(
    (patch: Partial<GlobalShaderParams>, recordUndo = true) => {
      if (net.role === 'spectator') return;
      const ops = docRef.current.patchGlobals(patch, { recordUndo });
      dispatchLocalOps(ops);
    },
    [dispatchLocalOps, net.role],
  );

  const undo = useCallback(() => {
    if (net.role === 'spectator') return;
    const ops = docRef.current.undo();
    dispatchLocalOps(ops);
  }, [dispatchLocalOps, net.role]);

  const redo = useCallback(() => {
    if (net.role === 'spectator') return;
    const ops = docRef.current.redo();
    dispatchLocalOps(ops);
  }, [dispatchLocalOps, net.role]);

  const sendPresence = useCallback(
    (cameraPos: Vec3, cursorWorld: Vec3, selectedNodeId: string | null) => {
      if (partitionedRef.current) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;

      const frame = encodePresenceFrame({
        peerId: net.peerId,
        displayName: net.peerId,
        role: net.role,
        colorHex: '#38bdf8',
        cameraPos,
        cursorWorld,
        selectedNodeId,
        isBot: false,
        updatedAt: Date.now(),
      });
      byteCounterRef.current += frame.byteLength;
      ws.send(frame);
    },
    [net.peerId, net.role],
  );

  const toggleBot = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const frame = encodeBotControlFrame(!net.botActive);
    byteCounterRef.current += frame.byteLength;
    ws.send(frame);
  }, [net.botActive]);

  const applyPreset = useCallback(
    async (presetId: string) => {
      await fetch(`/api/rooms/${encodeURIComponent(net.roomId)}/preset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetId }),
      });
    },
    [net.roomId],
  );

  const mintShareLink = useCallback(
    async (role: 'editor' | 'spectator'): Promise<string> => {
      const res = await fetch(`/api/rooms/${encodeURIComponent(net.roomId)}/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, ttlHours: 72 }),
      });
      const data = (await res.json()) as { token: string };
      const shareUrl = new URL(window.location.href);
      shareUrl.searchParams.set('room', net.roomId);
      shareUrl.searchParams.set('token', data.token);
      return shareUrl.toString();
    },
    [net.roomId],
  );

  return {
    scene,
    peers,
    net,
    canUndo,
    canRedo,
    upsertNode,
    patchNode,
    deleteNode,
    patchGlobals,
    undo,
    redo,
    sendPresence,
    toggleBot,
    togglePartition,
    applyPreset,
    mintShareLink,
  };
}
