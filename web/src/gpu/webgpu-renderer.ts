import type { ForceFieldKind, SpatialSceneState } from '@shared/types/scene.js';
import type { OrbitCamera3D } from './camera';
import { VEKTORSPACE_WGSL_SHADER } from './shaders.wgsl';

export const MAX_GPU_PARTICLES = 131_072;
export const MAX_FORCE_NODES = 16;

function kindToFloat(kind: ForceFieldKind): number {
  switch (kind) {
    case 'attractor':
      return 0;
    case 'vortex':
      return 1;
    case 'repulsor':
      return 2;
    case 'torus':
      return 3;
  }
}

export class WebGpuComputeRenderer {
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly computePipeline: GPUComputePipeline;
  private readonly renderPipeline: GPURenderPipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly uniformBuffer: GPUBuffer;
  private readonly forceNodeBuffer: GPUBuffer;
  private readonly particleBuffer: GPUBuffer;

  // Pre-allocated zero-GC CPU staging buffers
  private readonly uniformStaging = new Float32Array(32); // 128 bytes
  private readonly forceNodeStaging = new Float32Array(MAX_FORCE_NODES * 8); // 512 bytes

  private constructor(params: {
    device: GPUDevice;
    context: GPUCanvasContext;
    computePipeline: GPUComputePipeline;
    renderPipeline: GPURenderPipeline;
    bindGroup: GPUBindGroup;
    uniformBuffer: GPUBuffer;
    forceNodeBuffer: GPUBuffer;
    particleBuffer: GPUBuffer;
  }) {
    this.device = params.device;
    this.context = params.context;
    this.computePipeline = params.computePipeline;
    this.renderPipeline = params.renderPipeline;
    this.bindGroup = params.bindGroup;
    this.uniformBuffer = params.uniformBuffer;
    this.forceNodeBuffer = params.forceNodeBuffer;
    this.particleBuffer = params.particleBuffer;
  }

  public static async tryCreate(canvas: HTMLCanvasElement): Promise<WebGpuComputeRenderer | null> {
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      return null;
    }

    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      if (!adapter) return null;

      const device = await adapter.requestDevice();
      const context = canvas.getContext('webgpu');
      if (!context) return null;

      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({
        device,
        format,
        alphaMode: 'premultiplied',
      });

      const shaderModule = device.createShaderModule({
        label: 'vektorspace-compute-and-render',
        code: VEKTORSPACE_WGSL_SHADER,
      });

      // Seed initial 131,072 particles in a spherical shell (`8 floats = 32 bytes` per particle)
      const initData = new Float32Array(MAX_GPU_PARTICLES * 8);
      for (let i = 0; i < MAX_GPU_PARTICLES; i++) {
        const base = i * 8;
        const u = Math.random();
        const v = Math.random();
        const theta = u * Math.PI * 2;
        const phi = Math.acos(2 * v - 1);
        const r = 1.5 + Math.cbrt(Math.random()) * 6.2;

        initData[base + 0] = r * Math.sin(phi) * Math.cos(theta);
        initData[base + 1] = r * Math.cos(phi) * 0.65;
        initData[base + 2] = r * Math.sin(phi) * Math.sin(theta);
        initData[base + 3] = Math.random(); // life

        initData[base + 4] = -Math.sin(theta) * 1.4;
        initData[base + 5] = (Math.random() - 0.5) * 0.5;
        initData[base + 6] = Math.cos(theta) * 1.4;
        initData[base + 7] = Math.random(); // seed
      }

      const particleBuffer = device.createBuffer({
        label: 'particles-storage-vram',
        size: initData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        mappedAtCreation: true,
      });
      new Float32Array(particleBuffer.getMappedRange()).set(initData);
      particleBuffer.unmap();

      const uniformBuffer = device.createBuffer({
        label: 'sim-uniforms',
        size: 128,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const forceNodeBuffer = device.createBuffer({
        label: 'force-nodes-storage',
        size: MAX_FORCE_NODES * 32,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      const bindGroupLayout = device.createBindGroupLayout({
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.COMPUTE | GPUShaderStage.VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.COMPUTE | GPUShaderStage.VERTEX,
            buffer: { type: 'storage' },
          },
          {
            binding: 2,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [bindGroupLayout],
      });

      const computePipeline = device.createComputePipeline({
        layout: pipelineLayout,
        compute: {
          module: shaderModule,
          entryPoint: 'cs_main',
        },
      });

      const renderPipeline = device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'vs_main',
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [
            {
              format,
              blend: {
                // Additive plasma glow blending
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one',
                  operation: 'add',
                },
              },
            },
          ],
        },
        primitive: {
          topology: 'triangle-list',
        },
      });

      const bindGroup = device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer: particleBuffer } },
          { binding: 2, resource: { buffer: forceNodeBuffer } },
        ],
      });

      return new WebGpuComputeRenderer({
        device,
        context,
        computePipeline,
        renderPipeline,
        bindGroup,
        uniformBuffer,
        forceNodeBuffer,
        particleBuffer,
      });
    } catch {
      return null;
    }
  }

  public renderFrame(
    scene: SpatialSceneState,
    camera: OrbitCamera3D,
    dtSec: number,
    elapsedSec: number,
  ): number {
    const activeParticles = Math.min(
      MAX_GPU_PARTICLES,
      Math.max(4096, scene.globals.particleCount),
    );
    const cappedNodes = scene.nodes.slice(0, MAX_FORCE_NODES);

    // Pack ForceNodeGpu array into pre-allocated Float32Array (zero heap allocations!)
    this.forceNodeStaging.fill(0);
    for (let i = 0; i < cappedNodes.length; i++) {
      const node = cappedNodes[i]!;
      const off = i * 8;
      this.forceNodeStaging[off + 0] = node.position[0];
      this.forceNodeStaging[off + 1] = node.position[1];
      this.forceNodeStaging[off + 2] = node.position[2];
      this.forceNodeStaging[off + 3] = kindToFloat(node.kind);

      this.forceNodeStaging[off + 4] = node.strength;
      this.forceNodeStaging[off + 5] = node.radius;
      this.forceNodeStaging[off + 6] = node.spin;
      this.forceNodeStaging[off + 7] = node.enabled ? 1.0 : 0.0;
    }

    // Pack SimUniforms (32 floats = 128 bytes)
    const u = this.uniformStaging;
    u.set(camera.viewProjMatrix, 0); // floats 0..15
    u[16] = camera.rightVec[0];
    u[17] = camera.rightVec[1];
    u[18] = camera.rightVec[2];
    u[19] = scene.globals.pointSize;

    u[20] = camera.upVec[0];
    u[21] = camera.upVec[1];
    u[22] = camera.upVec[2];
    u[23] = activeParticles;

    u[24] = Math.min(0.033, dtSec) * scene.globals.timeScale;
    u[25] = elapsedSec;
    u[26] = scene.globals.turbulence;
    u[27] = scene.globals.noiseScale;

    u[28] = scene.globals.damping;
    u[29] = scene.globals.primaryHue;
    u[30] = scene.globals.secondaryHue;
    u[31] = cappedNodes.length;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, u);
    this.device.queue.writeBuffer(this.forceNodeBuffer, 0, this.forceNodeStaging);

    const encoder = this.device.createCommandEncoder();

    // Pass 1: Parallel WGSL Compute Shader Pass
    const computePass = encoder.beginComputePass();
    computePass.setPipeline(this.computePipeline);
    computePass.setBindGroup(0, this.bindGroup);
    computePass.dispatchWorkgroups(Math.ceil(activeParticles / 256));
    computePass.end();

    // Pass 2: Additive Energy Billboard Render Pass
    const textureView = this.context.getCurrentTexture().createView();
    const renderPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: textureView,
          clearValue: { r: 0.024, g: 0.035, b: 0.065, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    renderPass.setPipeline(this.renderPipeline);
    renderPass.setBindGroup(0, this.bindGroup);
    renderPass.draw(6, activeParticles, 0, 0);
    renderPass.end();

    this.device.queue.submit([encoder.finish()]);
    return activeParticles;
  }

  public destroy(): void {
    this.particleBuffer.destroy();
    this.uniformBuffer.destroy();
    this.forceNodeBuffer.destroy();
    this.device.destroy();
  }
}
