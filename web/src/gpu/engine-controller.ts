import type { GpuFrameTelemetry, SpatialSceneState } from '@shared/types/scene.js';
import type { OrbitCamera3D } from './camera';
import { WebGl2FallbackRenderer } from './webgl2-renderer';
import { WebGpuComputeRenderer } from './webgpu-renderer';

export class SpatialGpuEngine {
  private webgpu: WebGpuComputeRenderer | null = null;
  private webgl2: WebGl2FallbackRenderer | null = null;
  private backend: GpuFrameTelemetry['backend'] = 'initializing';

  private rafId = 0;
  private lastFrameMs = 0;
  private startMs = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private lastTelemetryReportMs = 0;

  private currentScene: SpatialSceneState;
  private readonly camera: OrbitCamera3D;
  private readonly canvas: HTMLCanvasElement;
  private readonly onTelemetry: (t: GpuFrameTelemetry) => void;
  private readonly onOverlayFrame: () => void;

  constructor(params: {
    canvas: HTMLCanvasElement;
    camera: OrbitCamera3D;
    initialScene: SpatialSceneState;
    onTelemetry: (t: GpuFrameTelemetry) => void;
    onOverlayFrame: () => void;
  }) {
    this.canvas = params.canvas;
    this.camera = params.camera;
    this.currentScene = params.initialScene;
    this.onTelemetry = params.onTelemetry;
    this.onOverlayFrame = params.onOverlayFrame;
  }

  public async start(): Promise<void> {
    // Attempt native WebGPU WGSL Compute Pipeline first; gracefully fall back to WebGL2
    this.webgpu = await WebGpuComputeRenderer.tryCreate(this.canvas);
    if (this.webgpu) {
      this.backend = 'webgpu-compute';
    } else {
      this.webgl2 = WebGl2FallbackRenderer.tryCreate(this.canvas);
      this.backend = 'webgl2-fallback';
    }

    this.startMs = performance.now();
    this.lastFrameMs = this.startMs;
    this.lastTelemetryReportMs = this.startMs;

    const loop = (nowMs: number) => {
      const t0 = performance.now();
      const dtSec = Math.max(0.001, (nowMs - this.lastFrameMs) / 1000);
      this.lastFrameMs = nowMs;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }

      this.camera.updateMatrices(w / h);
      const elapsedSec = (nowMs - this.startMs) / 1000;

      let renderedParticles = 0;
      if (this.webgpu) {
        renderedParticles = this.webgpu.renderFrame(
          this.currentScene,
          this.camera,
          dtSec,
          elapsedSec,
        );
      } else if (this.webgl2) {
        renderedParticles = this.webgl2.renderFrame(
          this.currentScene,
          this.camera,
          dtSec,
          elapsedSec,
        );
      }

      // Trigger zero-React-re-render 2D HUD gizmo & peer cursor projection sync
      this.onOverlayFrame();

      const cpuEncodeMs = performance.now() - t0;
      this.fpsAccum += 1 / dtSec;
      this.fpsFrames++;

      if (nowMs - this.lastTelemetryReportMs >= 450) {
        const avgFps = Math.min(144, Math.round(this.fpsAccum / Math.max(1, this.fpsFrames)));
        this.fpsAccum = 0;
        this.fpsFrames = 0;
        this.lastTelemetryReportMs = nowMs;

        this.onTelemetry({
          backend: this.backend,
          fps: avgFps,
          frameTimeMs: Math.round(cpuEncodeMs * 100) / 100,
          particleCount: renderedParticles,
          activeForceNodes: this.currentScene.nodes.filter((n) => n.enabled).length,
        });
      }

      this.rafId = requestAnimationFrame(loop);
    };

    this.rafId = requestAnimationFrame(loop);
  }

  public setSceneState(nextScene: SpatialSceneState): void {
    this.currentScene = nextScene;
  }

  public destroy(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.webgpu?.destroy();
    this.webgl2?.destroy();
  }
}
