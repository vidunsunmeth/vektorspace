import type {
  GpuFrameTelemetry,
  PeerPresenceState,
  RoomRole,
  SpatialForceNode,
  SpatialSceneState,
  Vec3,
} from '@shared/types/scene.js';
import { useCallback, useEffect, useRef } from 'react';
import { OrbitCamera3D } from '../gpu/camera';
import { SpatialGpuEngine } from '../gpu/engine-controller';

interface ViewportCanvasProps {
  scene: SpatialSceneState;
  peers: Map<string, PeerPresenceState>;
  selectedNodeId: string | null;
  role: RoomRole;
  onSelectNode: (id: string | null) => void;
  onPatchNodePosition: (id: string, pos: Vec3, recordUndo: boolean) => void;
  onTelemetry: (t: GpuFrameTelemetry) => void;
  onPresenceMove: (cameraPos: Vec3, cursorWorld: Vec3, selectedId: string | null) => void;
}

export function ViewportCanvas({
  scene,
  peers,
  selectedNodeId,
  role,
  onSelectNode,
  onPatchNodePosition,
  onTelemetry,
  onPresenceMove,
}: ViewportCanvasProps) {
  const gpuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraRef = useRef<OrbitCamera3D>(new OrbitCamera3D());
  const engineRef = useRef<SpatialGpuEngine | null>(null);

  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const peersRef = useRef(peers);
  peersRef.current = peers;
  const selectedRef = useRef(selectedNodeId);
  selectedRef.current = selectedNodeId;

  const dragRef = useRef<{
    mode: 'none' | 'orbit' | 'pan' | 'gizmo';
    nodeId: string | null;
    lastX: number;
    lastY: number;
    anchorPos: Vec3;
    moved: boolean;
  }>({
    mode: 'none',
    nodeId: null,
    lastX: 0,
    lastY: 0,
    anchorPos: [0, 0, 0],
    moved: false,
  });

  const lastPresenceEmitRef = useRef<number>(0);

  // Draws projected 3D force-field gizmos, axes, & remote multiplayer 3D cursors at 60fps
  const drawHudOverlay = useCallback(() => {
    const hud = hudCanvasRef.current;
    if (!hud) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = hud.getBoundingClientRect();
    const targetW = Math.max(1, Math.floor(rect.width * dpr));
    const targetH = Math.max(1, Math.floor(rect.height * dpr));
    if (hud.width !== targetW || hud.height !== targetH) {
      hud.width = targetW;
      hud.height = targetH;
    }

    const ctx = hud.getContext('2d');
    if (!ctx) return;
    const cam = cameraRef.current;
    const w = rect.width;
    const h = rect.height;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    // 1. Subtle 3D World Reference Horizon Crosshair
    const origin = cam.projectWorldToScreen([0, 0, 0], w, h);
    if (origin.visible) {
      const axisX = cam.projectWorldToScreen([2.2, 0, 0], w, h);
      const axisY = cam.projectWorldToScreen([0, 2.2, 0], w, h);
      const axisZ = cam.projectWorldToScreen([0, 0, 2.2], w, h);

      const drawAxis = (pt: typeof axisX, color: string) => {
        if (!pt.visible) return;
        ctx.beginPath();
        ctx.moveTo(origin.sx, origin.sy);
        ctx.lineTo(pt.sx, pt.sy);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      };
      drawAxis(axisX, 'rgba(248, 113, 113, 0.4)');
      drawAxis(axisY, 'rgba(52, 211, 153, 0.4)');
      drawAxis(axisZ, 'rgba(56, 189, 248, 0.4)');
    }

    // 2. Render 3D Spatial Force-Field Node Gizmos
    const activeScene = sceneRef.current;
    const selId = selectedRef.current;

    for (const node of activeScene.nodes) {
      const proj = cam.projectWorldToScreen(node.position, w, h);
      if (!proj.visible) continue;

      const isSelected = node.id === selId;
      const alpha = node.enabled ? 1.0 : 0.35;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Outer field influence ring
      const ringRadiusPx = isSelected ? 22 : 14;
      ctx.beginPath();
      ctx.arc(proj.sx, proj.sy, ringRadiusPx, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? '#ffffff' : node.colorHex;
      ctx.lineWidth = isSelected ? 2.2 : 1.4;
      if (node.kind === 'vortex' || node.kind === 'torus') {
        ctx.setLineDash([4, 3]);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Core handle diamond/circle
      ctx.beginPath();
      ctx.arc(proj.sx, proj.sy, isSelected ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = node.colorHex;
      ctx.fill();

      // Label tag
      ctx.font = `${isSelected ? '600' : '500'} 11px "JetBrains Mono", monospace`;
      const tag = `${node.name} [${node.kind.toUpperCase()}]`;
      const tw = ctx.measureText(tag).width;
      ctx.fillStyle = 'rgba(7, 11, 18, 0.82)';
      ctx.fillRect(proj.sx + ringRadiusPx + 5, proj.sy - 9, tw + 8, 17);
      ctx.fillStyle = isSelected ? '#ffffff' : '#cbd5e1';
      ctx.fillText(tag, proj.sx + ringRadiusPx + 9, proj.sy + 3.5);

      ctx.restore();
    }

    // 3. Render Remote Multiplayer Peer 3D Spatial Beacons & Camera Frustums
    for (const peer of peersRef.current.values()) {
      const pCursor = cam.projectWorldToScreen(peer.cursorWorld, w, h);
      if (!pCursor.visible) continue;

      ctx.save();
      // Glowing 3D peer crosshair
      ctx.strokeStyle = peer.colorHex;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(pCursor.sx, pCursor.sy, 9, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pCursor.sx - 13, pCursor.sy);
      ctx.lineTo(pCursor.sx + 13, pCursor.sy);
      ctx.moveTo(pCursor.sx, pCursor.sy - 13);
      ctx.lineTo(pCursor.sx, pCursor.sy + 13);
      ctx.stroke();

      // Callsign badge
      const label = `${peer.displayName} (${peer.role.toUpperCase()})`;
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      const lw = ctx.measureText(label).width;
      ctx.fillStyle = peer.colorHex;
      ctx.fillRect(pCursor.sx + 12, pCursor.sy - 20, lw + 10, 17);
      ctx.fillStyle = '#05080f';
      ctx.fillText(label, pCursor.sx + 17, pCursor.sy - 8);
      ctx.restore();
    }

    ctx.restore();
  }, []);

  // Boot Dual-GPU Engine once on mount
  useEffect(() => {
    const canvas = gpuCanvasRef.current;
    if (!canvas) return;

    const engine = new SpatialGpuEngine({
      canvas,
      camera: cameraRef.current,
      initialScene: sceneRef.current,
      onTelemetry,
      onOverlayFrame: drawHudOverlay,
    });
    engineRef.current = engine;
    engine.start();

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [drawHudOverlay, onTelemetry]);

  // Forward sparse CRDT scene updates directly to GPU staging controller
  useEffect(() => {
    engineRef.current?.setSceneState(scene);
  }, [scene]);

  const hitTestForceGizmo = (sx: number, sy: number, width: number, height: number): SpatialForceNode | null => {
    const cam = cameraRef.current;
    for (let i = scene.nodes.length - 1; i >= 0; i--) {
      const node = scene.nodes[i]!;
      const p = cam.projectWorldToScreen(node.position, width, height);
      if (!p.visible) continue;
      const dist = Math.hypot(sx - p.sx, sy - p.sy);
      if (dist <= 22) return node;
    }
    return null;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hud = hudCanvasRef.current;
    if (!hud) return;
    const rect = hud.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (e.button === 0 && !e.shiftKey) {
      const hitNode = hitTestForceGizmo(sx, sy, rect.width, rect.height);
      if (hitNode) {
        onSelectNode(hitNode.id);
        if (role !== 'spectator') {
          dragRef.current = {
            mode: 'gizmo',
            nodeId: hitNode.id,
            lastX: e.clientX,
            lastY: e.clientY,
            anchorPos: [...hitNode.position] as Vec3,
            moved: false,
          };
          return;
        }
      }
    }

    const isPan = e.button === 1 || e.button === 2 || e.shiftKey;
    dragRef.current = {
      mode: isPan ? 'pan' : 'orbit',
      nodeId: null,
      lastX: e.clientX,
      lastY: e.clientY,
      anchorPos: [0, 0, 0],
      moved: false,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hud = hudCanvasRef.current;
    if (!hud) return;
    const rect = hud.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const drag = dragRef.current;
    const cam = cameraRef.current;

    if (drag.mode === 'orbit') {
      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
      cam.rotate(-dx * 0.0065, dy * 0.0065);
    } else if (drag.mode === 'pan') {
      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      drag.moved = true;
      cam.pan(dx, dy, rect.height);
    } else if (drag.mode === 'gizmo' && drag.nodeId) {
      const totalDx = e.clientX - drag.lastX;
      const totalDy = e.clientY - drag.lastY;
      drag.moved = true;
      const offset = cam.screenDeltaToWorldOffset(totalDx, totalDy, drag.anchorPos, rect.height);
      const nextPos: Vec3 = [
        Number(Math.max(-16, Math.min(16, drag.anchorPos[0] + offset[0])).toFixed(3)),
        Number(Math.max(-16, Math.min(16, drag.anchorPos[1] + offset[1])).toFixed(3)),
        Number(Math.max(-16, Math.min(16, drag.anchorPos[2] + offset[2])).toFixed(3)),
      ];
      // Stream transient CRDT delta without flooding undo stack on every pixel
      onPatchNodePosition(drag.nodeId, nextPos, false);
    } else {
      const hovered = hitTestForceGizmo(sx, sy, rect.width, rect.height);
      hud.style.cursor = hovered ? (role === 'spectator' ? 'pointer' : 'move') : 'grab';
    }

    // Throttle binary 3D presence updates to ~18Hz
    const now = performance.now();
    if (now - lastPresenceEmitRef.current >= 55) {
      lastPresenceEmitRef.current = now;
      const worldCursor = cam.screenPointToFocalWorld(sx, sy, rect.width, rect.height);
      onPresenceMove(
        [
          Number(cam.eyePos[0].toFixed(2)),
          Number(cam.eyePos[1].toFixed(2)),
          Number(cam.eyePos[2].toFixed(2)),
        ],
        worldCursor,
        selectedRef.current,
      );
    }
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag.mode === 'gizmo' && drag.nodeId && drag.moved) {
      // Commit final drag position into Undo stack
      const finalNode = scene.nodes.find((n) => n.id === drag.nodeId);
      if (finalNode) {
        onPatchNodePosition(drag.nodeId, finalNode.position, true);
      }
    } else if (drag.mode === 'orbit' && !drag.moved && e.button === 0) {
      const hud = hudCanvasRef.current;
      if (hud) {
        const rect = hud.getBoundingClientRect();
        const hit = hitTestForceGizmo(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
        if (!hit) onSelectNode(null);
      }
    }
    dragRef.current = {
      mode: 'none',
      nodeId: null,
      lastX: 0,
      lastY: 0,
      anchorPos: [0, 0, 0],
      moved: false,
    };
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    cameraRef.current.zoom(e.deltaY > 0 ? 1.09 : 0.91);
  };

  return (
    <div className="viewport-container" onContextMenu={(e) => e.preventDefault()}>
      <canvas ref={gpuCanvasRef} className="gpu-canvas" />
      <canvas
        ref={hudCanvasRef}
        className="hud-canvas"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
      />

      <div className="viewport-controls-hint">
        <span>Drag: 3D Orbit</span>
        <span>·</span>
        <span>Shift+Drag / Right-Click: Pan</span>
        <span>·</span>
        <span>Scroll: Zoom</span>
        <span>·</span>
        <span>Drag Gizmo Ring: Sculpt Force Field</span>
        <button
          type="button"
          className="mini-cam-btn"
          onClick={() => cameraRef.current.reset()}
        >
          Reset Camera
        </button>
      </div>
    </div>
  );
}
