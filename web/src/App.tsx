import type { ForceFieldKind, GpuFrameTelemetry, SpatialForceNode } from '@shared/types/scene.js';
import { useCallback, useEffect, useState } from 'react';
import { InspectorPanel } from './components/InspectorPanel';
import { OutlinerSidebar } from './components/OutlinerSidebar';
import { TelemetryBar } from './components/TelemetryBar';
import { ViewportCanvas } from './components/ViewportCanvas';
import { useMultiplayerRoom } from './hooks/useMultiplayerRoom';

const KIND_DEFAULT_COLORS: Record<ForceFieldKind, string> = {
  attractor: '#fb923c',
  vortex: '#a78bfa',
  repulsor: '#fbbf24',
  torus: '#38bdf8',
};

export function App() {
  const {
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
  } = useMultiplayerRoom();

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>('node-core-torus');
  const [gpuTelemetry, setGpuTelemetry] = useState<GpuFrameTelemetry>({
    backend: 'initializing',
    fps: 60,
    frameTimeMs: 0.8,
    particleCount: scene.globals.particleCount,
    activeForceNodes: scene.nodes.length,
  });

  // Keyboard shortcuts for per-peer causal Undo/Redo (`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [redo, undo]);

  const handleAddNode = useCallback(
    (kind: ForceFieldKind) => {
      const id = `node-${kind}-${Math.random().toString(36).slice(2, 7)}`;
      const angle = Math.random() * Math.PI * 2;
      const r = 2.5 + Math.random() * 2.5;
      const newNode: SpatialForceNode = {
        id,
        name: `${kind.charAt(0).toUpperCase() + kind.slice(1)} ${scene.nodes.length + 1}`,
        kind,
        position: [
          Number((Math.cos(angle) * r).toFixed(2)),
          Number(((Math.random() - 0.5) * 3.0).toFixed(2)),
          Number((Math.sin(angle) * r).toFixed(2)),
        ],
        strength: 6.5,
        radius: 5.0,
        spin: kind === 'vortex' || kind === 'torus' ? 5.0 : 1.5,
        colorHex: KIND_DEFAULT_COLORS[kind],
        enabled: true,
      };
      upsertNode(newNode, true);
      setSelectedNodeId(id);
    },
    [scene.nodes.length, upsertNode],
  );

  const selectedNode = scene.nodes.find((n) => n.id === selectedNodeId) ?? null;

  return (
    <div className="vektor-app">
      <TelemetryBar
        gpu={gpuTelemetry}
        net={net}
        peers={peers}
        onToggleBot={toggleBot}
        onTogglePartition={togglePartition}
        onMintShareLink={mintShareLink}
      />

      <main className="studio-body">
        <OutlinerSidebar
          nodes={scene.nodes}
          selectedId={selectedNodeId}
          role={net.role}
          onSelect={setSelectedNodeId}
          onAddNode={handleAddNode}
          onToggleEnabled={(n) => patchNode(n.id, { enabled: !n.enabled }, true)}
          onDeleteNode={(id) => {
            deleteNode(id);
            if (selectedNodeId === id) setSelectedNodeId(null);
          }}
          onApplyPreset={applyPreset}
        />

        <ViewportCanvas
          scene={scene}
          peers={peers}
          selectedNodeId={selectedNodeId}
          role={net.role}
          onSelectNode={setSelectedNodeId}
          onPatchNodePosition={(id, pos, recordUndo) => patchNode(id, { position: pos }, recordUndo)}
          onTelemetry={setGpuTelemetry}
          onPresenceMove={sendPresence}
        />

        <InspectorPanel
          selectedNode={selectedNode}
          globals={scene.globals}
          role={net.role}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
          onPatchNode={(id, patch) => patchNode(id, patch, true)}
          onPatchGlobals={(patch) => patchGlobals(patch, true)}
        />
      </main>
    </div>
  );
}
