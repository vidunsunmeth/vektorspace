export type RoomRole = 'owner' | 'editor' | 'spectator';

export type ForceFieldKind = 'attractor' | 'vortex' | 'repulsor' | 'torus';

export type Vec3 = [number, number, number];

export interface SpatialForceNode {
  id: string;
  name: string;
  kind: ForceFieldKind;
  position: Vec3;
  /** Positive pulls/swirls inward; magnitude [0.1 .. 25.0] */
  strength: number;
  /** Falloff influence radius in world units [0.4 .. 18.0] */
  radius: number;
  /** Rotational curl / orbital frequency [-12.0 .. 12.0] */
  spin: number;
  /** Hex color `#rrggbb` used for gizmo beacon & local particle tint */
  colorHex: string;
  enabled: boolean;
}

export interface GlobalShaderParams {
  particleCount: number;
  turbulence: number;
  noiseScale: number;
  damping: number;
  timeScale: number;
  pointSize: number;
  primaryHue: number;
  secondaryHue: number;
}

export interface SpatialSceneState {
  globals: GlobalShaderParams;
  nodes: SpatialForceNode[];
}

export interface PeerPresenceState {
  peerId: string;
  displayName: string;
  role: RoomRole;
  colorHex: string;
  cameraPos: Vec3;
  cursorWorld: Vec3;
  selectedNodeId: string | null;
  isBot: boolean;
  updatedAt: number;
}

export interface GpuFrameTelemetry {
  backend: 'webgpu-compute' | 'webgl2-fallback' | 'initializing';
  fps: number;
  frameTimeMs: number;
  particleCount: number;
  activeForceNodes: number;
}
