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

interface LabelRect {
  nodeId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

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

function rectsOverlap(a: LabelRect, b: LabelRect, pad = 4): boolean {
  return (
    a.x - pad < b.x + b.w &&
    a.x + a.w + pad > b.x &&
    a.y - pad < b.y + b.h &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Resolves 2D screen-space bounding-box collisions among projected 3D gizmo & peer labels
 * so co-located 3D primitives (e.g. concentric ring + core shield at [0, 0, 0]) never overlap!
 */
function placeNonOverlappingLabel(
  anchorX: number,
  anchorY: number,
  ringRadius: number,
  boxW: number,
  boxH: number,
  placed: ReadonlyArray<LabelRect>,
  nodeId: string | null,
  viewportW: number,
  viewportH: number,
): LabelRect {
  const candidateOffsets: Array<[number, number]> = [
    [ringRadius + 8, -boxH * 0.5],
    [ringRadius + 8, -boxH - 10],
    [ringRadius + 8, 10],
    [-ringRadius - 8 - boxW, -boxH * 0.5],
    [-ringRadius - 8 - boxW, -boxH - 10],
    [-ringRadius - 8 - boxW, 10],
    [-boxW * 0.5, -ringRadius - boxH - 10],
    [-boxW * 0.5, ringRadius + 10],
  ];

  for (const [ox, oy] of candidateOffsets) {
    const candidate: LabelRect = {
      nodeId,
      x: Math.max(8, Math.min(viewportW - boxW - 8, anchorX + ox)),
      y: Math.max(8, Math.min(viewportH - boxH - 48, anchorY + oy)),
      w: boxW,
      h: boxH,
    };
    if (!placed.some((p) => rectsOverlap(candidate, p))) {
      return candidate;
    }
  }

  // Fallback vertical stack spiral if >8 nodes cluster tightly at one screen point
  let stackY = anchorY + ringRadius + 12;
  while (stackY < viewportH - 60) {
    const candidate: LabelRect = {
      nodeId,
      x: Math.max(8, Math.min(viewportW - boxW - 8, anchorX + ringRadius + 8)),
      y: stackY,
      w: boxW,
      h: boxH,
    };
    if (!placed.some((p) => rectsOverlap(candidate, p))) {
      return candidate;
    }
    stackY += boxH + 6;
  }

  return {
    nodeId,
    x: anchorX + ringRadius + 8,
    y: anchorY - boxH * 0.5,
    w: boxW,
    h: boxH,
  };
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
  const renderedLabelsRef = useRef<LabelRect[]>([]);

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

    // 1. Subtle 3D World Reference Origin Axes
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
        ctx.lineWidth = 1.2;
        ctx.stroke();
      };
      drawAxis(axisX, 'rgba(248, 113, 113, 0.35)');
      drawAxis(axisY, 'rgba(52, 211, 153, 0.35)');
      drawAxis(axisZ, 'rgba(56, 189, 248, 0.35)');
    }

    // 2. Two-Pass Collision-Free Gizmo & Peer Rendering:
    // Pass 2A: Project all gizmo rings & peer reticles first and reserve their circle bounding boxes
    // so NO label pill can ever be placed underneath ANY gizmo ring or moving peer cursor!
    const activeScene = sceneRef.current;
    const selId = selectedRef.current;
    const placedLabels: LabelRect[] = [];
    const screenClusters = new Map<string, number>();

    const projectedNodes: Array<{
      node: SpatialForceNode;
      sx: number;
      sy: number;
      ringRadiusPx: number;
      isSelected: boolean;
    }> = [];

    for (const node of activeScene.nodes) {
      const proj = cam.projectWorldToScreen(node.position, w, h);
      if (!proj.visible) continue;

      const clusterKey = `${Math.round(proj.sx / 12)},${Math.round(proj.sy / 12)}`;
      const concentricIndex = screenClusters.get(clusterKey) ?? 0;
      screenClusters.set(clusterKey, concentricIndex + 1);

      const isSelected = node.id === selId;
      const ringRadiusPx = (isSelected ? 20 : 13) + concentricIndex * 6;

      projectedNodes.push({
        node,
        sx: proj.sx,
        sy: proj.sy,
        ringRadiusPx,
        isSelected,
      });

      placedLabels.push({
        nodeId: null,
        x: proj.sx - ringRadiusPx - 4,
        y: proj.sy - ringRadiusPx - 4,
        w: ringRadiusPx * 2 + 8,
        h: ringRadiusPx * 2 + 8,
      });
    }

    const projectedPeers: Array<{
      peer: PeerPresenceState;
      sx: number;
      sy: number;
    }> = [];

    for (const peer of peersRef.current.values()) {
      const pCursor = cam.projectWorldToScreen(peer.cursorWorld, w, h);
      if (!pCursor.visible) continue;
      projectedPeers.push({ peer, sx: pCursor.sx, sy: pCursor.sy });
      placedLabels.push({
        nodeId: null,
        x: pCursor.sx - 15,
        y: pCursor.sy - 15,
        w: 30,
        h: 30,
      });
    }

    // Pass 2B: Draw all gizmo rings and place non-overlapping label pills
    for (const item of projectedNodes) {
      const { node, sx, sy, ringRadiusPx, isSelected } = item;
      const alpha = node.enabled ? 1.0 : 0.38;

      ctx.save();
      ctx.globalAlpha = alpha;

      ctx.beginPath();
      ctx.arc(sx, sy, ringRadiusPx, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? '#ffffff' : node.colorHex;
      ctx.lineWidth = isSelected ? 2.2 : 1.5;
      if (node.kind === 'vortex' || node.kind === 'torus') {
        ctx.setLineDash([4, 3]);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(sx, sy, isSelected ? 5.5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = node.colorHex;
      ctx.fill();

      ctx.font = `${isSelected ? '600' : '500'} 11px "JetBrains Mono", monospace`;
      const tag = `${node.name} [${node.kind.toUpperCase()}]`;
      const tw = ctx.measureText(tag).width;
      const boxW = tw + 12;
      const boxH = 19;

      const labelBox = placeNonOverlappingLabel(
        sx,
        sy,
        ringRadiusPx,
        boxW,
        boxH,
        placedLabels,
        node.id,
        w,
        h,
      );
      placedLabels.push(labelBox);

      const labelEdgeX =
        labelBox.x > sx ? labelBox.x : Math.min(labelBox.x + labelBox.w, sx);
      const labelMidY = labelBox.y + labelBox.h * 0.5;
      const angle = Math.atan2(labelMidY - sy, labelEdgeX - sx);
      const startX = sx + Math.cos(angle) * ringRadiusPx;
      const startY = sy + Math.sin(angle) * ringRadiusPx;

      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(labelEdgeX, labelMidY);
      ctx.strokeStyle = isSelected ? 'rgba(255, 255, 255, 0.7)' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      ctx.fillStyle = isSelected ? 'rgba(15, 23, 42, 0.94)' : 'rgba(7, 11, 18, 0.88)';
      ctx.fillRect(labelBox.x, labelBox.y, labelBox.w, labelBox.h);
      ctx.strokeStyle = isSelected ? '#ffffff' : `${node.colorHex}88`;
      ctx.lineWidth = isSelected ? 1.3 : 1.0;
      ctx.strokeRect(labelBox.x, labelBox.y, labelBox.w, labelBox.h);

      ctx.fillStyle = isSelected ? '#ffffff' : '#e2e8f0';
      ctx.fillText(tag, labelBox.x + 6, labelBox.y + 13);

      ctx.restore();
    }

    // Pass 2C: Render Remote Multiplayer Peer 3D Spatial Beacons
    for (const { peer, sx, sy } of projectedPeers) {
      ctx.save();
      ctx.strokeStyle = peer.colorHex;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sx, sy, 9, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sx - 13, sy);
      ctx.lineTo(sx + 13, sy);
      ctx.moveTo(sx, sy - 13);
      ctx.lineTo(sx, sy + 13);
      ctx.stroke();

      const label = `${peer.displayName} (${peer.role.toUpperCase()})`;
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      const lw = ctx.measureText(label).width;
      const peerBox = placeNonOverlappingLabel(
        sx,
        sy,
        14,
        lw + 12,
        18,
        placedLabels,
        null,
        w,
        h,
      );
      placedLabels.push(peerBox);

      ctx.fillStyle = peer.colorHex;
      ctx.fillRect(peerBox.x, peerBox.y, peerBox.w, peerBox.h);
      ctx.fillStyle = '#05080f';
      ctx.fillText(label, peerBox.x + 6, peerBox.y + 12.5);
      ctx.restore();
    }

    renderedLabelsRef.current = placedLabels.filter((l) => l.nodeId !== null);
    ctx.restore();
  }, []);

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

  useEffect(() => {
    engineRef.current?.setSceneState(scene);
  }, [scene]);

  const hitTestForceGizmo = (
    sx: number,
    sy: number,
    width: number,
    height: number,
  ): SpatialForceNode | null => {
    // 1. Check displaced non-overlapping label pills first so concentric [0,0,0] nodes are individually clickable!
    for (let i = renderedLabelsRef.current.length - 1; i >= 0; i--) {
      const box = renderedLabelsRef.current[i]!;
      if (
        box.nodeId &&
        sx >= box.x &&
        sx <= box.x + box.w &&
        sy >= box.y &&
        sy <= box.y + box.h
      ) {
        const found = scene.nodes.find((n) => n.id === box.nodeId);
        if (found) return found;
      }
    }

    // 2. Check projected 3D gizmo rings
    const cam = cameraRef.current;
    for (let i = scene.nodes.length - 1; i >= 0; i--) {
      const node = scene.nodes[i]!;
      const p = cam.projectWorldToScreen(node.position, width, height);
      if (!p.visible) continue;
      const dist = Math.hypot(sx - p.sx, sy - p.sy);
      if (dist <= 24) return node;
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
      onPatchNodePosition(drag.nodeId, nextPos, false);
    } else {
      const hovered = hitTestForceGizmo(sx, sy, rect.width, rect.height);
      hud.style.cursor = hovered ? (role === 'spectator' ? 'pointer' : 'move') : 'grab';
    }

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
      const finalNode = scene.nodes.find((n) => n.id === drag.nodeId);
      if (finalNode) {
        onPatchNodePosition(drag.nodeId, finalNode.position, true);
      }
    } else if (drag.mode === 'orbit' && !drag.moved && e.button === 0) {
      const hud = hudCanvasRef.current;
      if (hud) {
        const rect = hud.getBoundingClientRect();
        const hit = hitTestForceGizmo(
          e.clientX - rect.left,
          e.clientY - rect.top,
          rect.width,
          rect.height,
        );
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
        <span>Drag: Orbit</span>
        <span>·</span>
        <span>Shift+Drag: Pan</span>
        <span>·</span>
        <span>Scroll: Zoom</span>
        <span>·</span>
        <span>Drag Ring/Label: Sculpt</span>
        <button type="button" className="mini-cam-btn" onClick={() => cameraRef.current.reset()}>
          Reset View
        </button>
      </div>
    </div>
  );
}
