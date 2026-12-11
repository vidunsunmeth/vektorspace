import type {
  ForceFieldKind,
  GlobalShaderParams,
  RoomRole,
  SpatialForceNode,
  Vec3,
} from '@shared/types/scene.js';
import { Redo2, Sliders, Undo2 } from 'lucide-react';

interface InspectorPanelProps {
  selectedNode: SpatialForceNode | null;
  globals: GlobalShaderParams;
  role: RoomRole;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onPatchNode: (id: string, patch: Partial<Omit<SpatialForceNode, 'id'>>) => void;
  onPatchGlobals: (patch: Partial<GlobalShaderParams>) => void;
}

const PARTICLE_TIERS = [
  { label: '32K', value: 32768 },
  { label: '65K', value: 65536 },
  { label: '131K', value: 131072 },
];

export function InspectorPanel({
  selectedNode,
  globals,
  role,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onPatchNode,
  onPatchGlobals,
}: InspectorPanelProps) {
  const readOnly = role === 'spectator';

  const updateAxis = (axisIndex: 0 | 1 | 2, val: number) => {
    if (!selectedNode) return;
    const nextPos: Vec3 = [...selectedNode.position] as Vec3;
    nextPos[axisIndex] = val;
    onPatchNode(selectedNode.id, { position: nextPos });
  };

  return (
    <aside className="inspector-sidebar">
      <div className="undo-bar">
        <span className="undo-title">Causal HLC History</span>
        <div className="undo-btns">
          <button
            type="button"
            className="secondary-btn"
            disabled={readOnly || !canUndo}
            onClick={onUndo}
            title="Causal per-peer Undo"
          >
            <Undo2 size={13} /> Undo
          </button>
          <button
            type="button"
            className="secondary-btn"
            disabled={readOnly || !canRedo}
            onClick={onRedo}
            title="Causal per-peer Redo"
          >
            <Redo2 size={13} /> Redo
          </button>
        </div>
      </div>

      {selectedNode ? (
        <div className="panel-block">
          <div className="block-header">
            <h2>Selected Force Primitive</h2>
          </div>

          <label className="field-group">
            <span>Node Label</span>
            <input
              type="text"
              className="text-input"
              disabled={readOnly}
              value={selectedNode.name}
              onChange={(e) => onPatchNode(selectedNode.id, { name: e.target.value })}
            />
          </label>

          <div className="two-col">
            <label className="field-group">
              <span>Field Equation</span>
              <select
                className="select-input"
                disabled={readOnly}
                value={selectedNode.kind}
                onChange={(e) =>
                  onPatchNode(selectedNode.id, { kind: e.target.value as ForceFieldKind })
                }
              >
                <option value="attractor">Plummer Attractor</option>
                <option value="vortex">Helical Vortex</option>
                <option value="repulsor">Magnetic Repulsor</option>
                <option value="torus">Harmonic Torus</option>
              </select>
            </label>

            <label className="field-group">
              <span>Beacon Color</span>
              <input
                type="color"
                className="color-input"
                disabled={readOnly}
                value={selectedNode.colorHex}
                onChange={(e) => onPatchNode(selectedNode.id, { colorHex: e.target.value })}
              />
            </label>
          </div>

          <div className="xyz-group">
            <span>3D World Position (X / Y / Z)</span>
            <div className="xyz-inputs">
              {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                <label key={axis}>
                  <em>{axis}</em>
                  <input
                    type="number"
                    step={0.2}
                    min={-16}
                    max={16}
                    disabled={readOnly}
                    value={selectedNode.position[idx as 0 | 1 | 2]}
                    onChange={(e) => updateAxis(idx as 0 | 1 | 2, Number(e.target.value))}
                  />
                </label>
              ))}
            </div>
          </div>

          <label className="slider-row">
            <div className="slider-top">
              <span>Field Strength</span>
              <strong>{selectedNode.strength.toFixed(1)}</strong>
            </div>
            <input
              type="range"
              min={0.2}
              max={18}
              step={0.2}
              disabled={readOnly}
              value={selectedNode.strength}
              onChange={(e) => onPatchNode(selectedNode.id, { strength: Number(e.target.value) })}
            />
          </label>

          <label className="slider-row">
            <div className="slider-top">
              <span>Falloff Radius</span>
              <strong>{selectedNode.radius.toFixed(1)}u</strong>
            </div>
            <input
              type="range"
              min={0.6}
              max={14}
              step={0.2}
              disabled={readOnly}
              value={selectedNode.radius}
              onChange={(e) => onPatchNode(selectedNode.id, { radius: Number(e.target.value) })}
            />
          </label>

          <label className="slider-row">
            <div className="slider-top">
              <span>Rotational Curl / Spin</span>
              <strong>{selectedNode.spin.toFixed(1)}</strong>
            </div>
            <input
              type="range"
              min={-12}
              max={12}
              step={0.2}
              disabled={readOnly}
              value={selectedNode.spin}
              onChange={(e) => onPatchNode(selectedNode.id, { spin: Number(e.target.value) })}
            />
          </label>
        </div>
      ) : (
        <div className="panel-block empty-selection">
          Click any 3D force ring in the viewport or outliner to inspect & sculpt its field
          registers.
        </div>
      )}

      <div className="panel-block">
        <div className="block-header">
          <h2>
            <Sliders size={14} /> WGSL Compute Shader Uniforms
          </h2>
        </div>

        <div className="field-group">
          <span>VRAM Particle Dispatch Tier</span>
          <div className="tier-pills">
            {PARTICLE_TIERS.map((tier) => (
              <button
                key={tier.value}
                type="button"
                disabled={readOnly}
                className={globals.particleCount === tier.value ? 'tier-btn active' : 'tier-btn'}
                onClick={() => onPatchGlobals({ particleCount: tier.value })}
              >
                {tier.label}
              </button>
            ))}
          </div>
        </div>

        <label className="slider-row">
          <div className="slider-top">
            <span>3D Curl-Noise Turbulence</span>
            <strong>{globals.turbulence.toFixed(2)}</strong>
          </div>
          <input
            type="range"
            min={0}
            max={3.5}
            step={0.05}
            disabled={readOnly}
            value={globals.turbulence}
            onChange={(e) => onPatchGlobals({ turbulence: Number(e.target.value) })}
          />
        </label>

        <label className="slider-row">
          <div className="slider-top">
            <span>Curl Spatial Frequency</span>
            <strong>{globals.noiseScale.toFixed(2)}</strong>
          </div>
          <input
            type="range"
            min={0.1}
            max={1.2}
            step={0.02}
            disabled={readOnly}
            value={globals.noiseScale}
            onChange={(e) => onPatchGlobals({ noiseScale: Number(e.target.value) })}
          />
        </label>

        <label className="slider-row">
          <div className="slider-top">
            <span>Symplectic Velocity Damping</span>
            <strong>{globals.damping.toFixed(3)}</strong>
          </div>
          <input
            type="range"
            min={0.88}
            max={0.995}
            step={0.003}
            disabled={readOnly}
            value={globals.damping}
            onChange={(e) => onPatchGlobals({ damping: Number(e.target.value) })}
          />
        </label>

        <label className="slider-row">
          <div className="slider-top">
            <span>Simulation Time Scale</span>
            <strong>{globals.timeScale.toFixed(2)}×</strong>
          </div>
          <input
            type="range"
            min={0}
            max={2.2}
            step={0.05}
            disabled={readOnly}
            value={globals.timeScale}
            onChange={(e) => onPatchGlobals({ timeScale: Number(e.target.value) })}
          />
        </label>

        <label className="slider-row">
          <div className="slider-top">
            <span>Billboard Energy Radius</span>
            <strong>{globals.pointSize.toFixed(1)}</strong>
          </div>
          <input
            type="range"
            min={1.0}
            max={5.5}
            step={0.1}
            disabled={readOnly}
            value={globals.pointSize}
            onChange={(e) => onPatchGlobals({ pointSize: Number(e.target.value) })}
          />
        </label>

        <div className="two-col">
          <label className="slider-row">
            <div className="slider-top">
              <span>Low-V Hue</span>
              <strong>{Math.round(globals.primaryHue)}°</strong>
            </div>
            <input
              type="range"
              min={0}
              max={360}
              step={1}
              disabled={readOnly}
              value={globals.primaryHue}
              onChange={(e) => onPatchGlobals({ primaryHue: Number(e.target.value) })}
            />
          </label>

          <label className="slider-row">
            <div className="slider-top">
              <span>High-V Hue</span>
              <strong>{Math.round(globals.secondaryHue)}°</strong>
            </div>
            <input
              type="range"
              min={0}
              max={360}
              step={1}
              disabled={readOnly}
              value={globals.secondaryHue}
              onChange={(e) => onPatchGlobals({ secondaryHue: Number(e.target.value) })}
            />
          </label>
        </div>
      </div>
    </aside>
  );
}
