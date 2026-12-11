import { SPATIAL_PRESETS } from '@shared/presets/scenes.js';
import type { ForceFieldKind, RoomRole, SpatialForceNode } from '@shared/types/scene.js';
import { Eye, EyeOff, Magnet, Orbit, Plus, ShieldAlert, Sparkles, Trash2, Wind } from 'lucide-react';

interface OutlinerSidebarProps {
  nodes: SpatialForceNode[];
  selectedId: string | null;
  role: RoomRole;
  onSelect: (id: string) => void;
  onAddNode: (kind: ForceFieldKind) => void;
  onToggleEnabled: (node: SpatialForceNode) => void;
  onDeleteNode: (id: string) => void;
  onApplyPreset: (presetId: string) => void;
}

const KIND_ICON: Record<ForceFieldKind, typeof Magnet> = {
  attractor: Magnet,
  vortex: Wind,
  repulsor: ShieldAlert,
  torus: Orbit,
};

export function OutlinerSidebar({
  nodes,
  selectedId,
  role,
  onSelect,
  onAddNode,
  onToggleEnabled,
  onDeleteNode,
  onApplyPreset,
}: OutlinerSidebarProps) {
  const readOnly = role === 'spectator';

  return (
    <aside className="outliner-sidebar">
      <div className="panel-block">
        <div className="block-header">
          <h2>Spatial Force Primitives ({nodes.length})</h2>
        </div>

        <div className="spawn-grid">
          <button
            type="button"
            className="spawn-btn"
            disabled={readOnly || nodes.length >= 16}
            onClick={() => onAddNode('attractor')}
          >
            <Plus size={13} /> Attractor
          </button>
          <button
            type="button"
            className="spawn-btn"
            disabled={readOnly || nodes.length >= 16}
            onClick={() => onAddNode('vortex')}
          >
            <Plus size={13} /> Vortex
          </button>
          <button
            type="button"
            className="spawn-btn"
            disabled={readOnly || nodes.length >= 16}
            onClick={() => onAddNode('repulsor')}
          >
            <Plus size={13} /> Repulsor
          </button>
          <button
            type="button"
            className="spawn-btn"
            disabled={readOnly || nodes.length >= 16}
            onClick={() => onAddNode('torus')}
          >
            <Plus size={13} /> Torus Ring
          </button>
        </div>

        <ul className="node-tree">
          {nodes.map((node) => {
            const Icon = KIND_ICON[node.kind];
            const active = node.id === selectedId;
            return (
              <li
                key={node.id}
                className={`node-row ${active ? 'selected' : ''} ${!node.enabled ? 'muted' : ''}`}
                onClick={() => onSelect(node.id)}
              >
                <span className="node-swatch" style={{ background: node.colorHex }} />
                <Icon size={14} className="node-kind-icon" />
                <div className="node-text">
                  <span className="node-name">{node.name}</span>
                  <span className="node-coords">
                    [{node.position[0].toFixed(1)}, {node.position[1].toFixed(1)},{' '}
                    {node.position[2].toFixed(1)}]
                  </span>
                </div>
                {!readOnly && (
                  <div className="node-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="micro-icon-btn"
                      onClick={() => onToggleEnabled(node)}
                      title={node.enabled ? 'Mute force field' : 'Enable force field'}
                    >
                      {node.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      type="button"
                      className="micro-icon-btn danger"
                      onClick={() => onDeleteNode(node.id)}
                      title="Tombstone delete (CRDT)"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="panel-block presets-block">
        <div className="block-header">
          <h2>
            <Sparkles size={14} /> Physics Scene Presets
          </h2>
        </div>
        <div className="preset-list">
          {SPATIAL_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="preset-card"
              disabled={readOnly}
              onClick={() => onApplyPreset(preset.id)}
            >
              <strong>{preset.title}</strong>
              <span>{preset.description}</span>
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}
