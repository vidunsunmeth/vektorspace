import type { SpatialSceneState } from '@shared/types/scene.js';
import type { OrbitCamera3D } from './camera';

const MAX_FALLBACK_PARTICLES = 24_576;

const VS_GLSL = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_posSpeed; // xyz = pos, w = speed

uniform mat4 u_viewProj;
uniform float u_pointSize;
uniform float u_primaryHue;
uniform float u_secondaryHue;

out vec4 v_color;

vec3 hsv2rgb(float hDeg, float s, float v) {
  float h = fract(hDeg / 360.0) * 6.0;
  float c = v * s;
  float x = c * (1.0 - abs(mod(h, 2.0) - 1.0));
  float m = v - c;
  vec3 rgb = vec3(0.0);
  if (h < 1.0) rgb = vec3(c, x, 0.0);
  else if (h < 2.0) rgb = vec3(x, c, 0.0);
  else if (h < 3.0) rgb = vec3(0.0, c, x);
  else if (h < 4.0) rgb = vec3(0.0, x, c);
  else if (h < 5.0) rgb = vec3(x, 0.0, c);
  else rgb = vec3(c, 0.0, x);
  return rgb + vec3(m);
}

void main() {
  gl_Position = u_viewProj * vec4(a_posSpeed.xyz, 1.0);
  float dist = max(1.0, gl_Position.w);
  float speedNorm = clamp(a_posSpeed.w / 11.0, 0.0, 1.0);
  gl_PointSize = clamp((u_pointSize * 18.0) / dist, 1.2, 18.0);
  float hue = mix(u_primaryHue, u_secondaryHue, speedNorm);
  vec3 col = hsv2rgb(hue, mix(0.85, 0.4, speedNorm), 1.0);
  v_color = vec4(col, 0.45 + 0.4 * speedNorm);
}
`;

const FS_GLSL = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;

void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float rSq = dot(c, c);
  if (rSq > 1.0) discard;
  float glow = exp(-rSq * 3.1);
  outColor = vec4(v_color.rgb * glow, v_color.a * glow);
}
`;

/**
 * Automatic Zero-Crash WebGL2 Hardware Fallback Renderer.
 * Ensures devices or browsers without WebGPU enabled still experience 60fps 3D spatial
 * force-field sculpting with identical camera & CRDT node behavior.
 */
export class WebGl2FallbackRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly posSpeedData = new Float32Array(MAX_FALLBACK_PARTICLES * 4);
  private readonly velLifeData = new Float32Array(MAX_FALLBACK_PARTICLES * 4);

  private readonly uViewProj: WebGLUniformLocation | null;
  private readonly uPointSize: WebGLUniformLocation | null;
  private readonly uPrimaryHue: WebGLUniformLocation | null;
  private readonly uSecondaryHue: WebGLUniformLocation | null;

  private constructor(gl: WebGL2RenderingContext, program: WebGLProgram) {
    this.gl = gl;
    this.program = program;
    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;

    this.uViewProj = gl.getUniformLocation(program, 'u_viewProj');
    this.uPointSize = gl.getUniformLocation(program, 'u_pointSize');
    this.uPrimaryHue = gl.getUniformLocation(program, 'u_primaryHue');
    this.uSecondaryHue = gl.getUniformLocation(program, 'u_secondaryHue');

    for (let i = 0; i < MAX_FALLBACK_PARTICLES; i++) {
      this.respawnParticle(i);
    }

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.posSpeedData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.bindVertexArray(null);
  }

  public static tryCreate(canvas: HTMLCanvasElement): WebGl2FallbackRenderer | null {
    const gl = canvas.getContext('webgl2', { antialias: true, premultipliedAlpha: false });
    if (!gl) return null;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VS_GLSL);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_GLSL);
    if (!vs || !fs) return null;

    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      return null;
    }

    return new WebGl2FallbackRenderer(gl, prog);
  }

  private respawnParticle(idx: number): void {
    const b = idx * 4;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = 1.4 + Math.cbrt(Math.random()) * 5.8;

    this.posSpeedData[b + 0] = r * Math.sin(phi) * Math.cos(theta);
    this.posSpeedData[b + 1] = r * Math.cos(phi) * 0.65;
    this.posSpeedData[b + 2] = r * Math.sin(phi) * Math.sin(theta);
    this.posSpeedData[b + 3] = 1.2;

    this.velLifeData[b + 0] = -Math.sin(theta) * 1.3;
    this.velLifeData[b + 1] = (Math.random() - 0.5) * 0.4;
    this.velLifeData[b + 2] = Math.cos(theta) * 1.3;
    this.velLifeData[b + 3] = 0.6 + Math.random() * 0.4;
  }

  public renderFrame(
    scene: SpatialSceneState,
    camera: OrbitCamera3D,
    dtSec: number,
    elapsedSec: number,
  ): number {
    const gl = this.gl;
    const count = Math.min(
      MAX_FALLBACK_PARTICLES,
      Math.max(4096, Math.floor(scene.globals.particleCount * 0.35)),
    );

    const dt = Math.min(0.033, dtSec) * scene.globals.timeScale;
    const damp = Math.pow(scene.globals.damping, dt * 60);
    const turb = scene.globals.turbulence;
    const nScale = scene.globals.noiseScale;
    const activeNodes = scene.nodes.filter((n) => n.enabled);

    const ps = this.posSpeedData;
    const vl = this.velLifeData;

    for (let i = 0; i < count; i++) {
      const b = i * 4;
      let px = ps[b]!;
      let py = ps[b + 1]!;
      let pz = ps[b + 2]!;

      let vx = vl[b]!;
      let vy = vl[b + 1]!;
      let vz = vl[b + 2]!;
      let life = vl[b + 3]! - dt * 0.11;

      if (life <= 0 || px * px + py * py + pz * pz > 1024) {
        this.respawnParticle(i);
        continue;
      }

      // Trigonometric curl-field approximation on CPU
      let ax = Math.sin(py * nScale * 2.2 + elapsedSec * 0.7) * turb * 2.4;
      let ay = Math.cos(pz * nScale * 2.2 + elapsedSec * 0.5) * turb * 2.4;
      let az = Math.sin(px * nScale * 2.2 - elapsedSec * 0.6) * turb * 2.4;

      for (let nIdx = 0; nIdx < activeNodes.length; nIdx++) {
        const node = activeNodes[nIdx]!;
        const dx = node.position[0] - px;
        const dy = node.position[1] - py;
        const dz = node.position[2] - pz;
        const distSq = dx * dx + dy * dy + dz * dz;
        const invDist = 1.0 / Math.sqrt(distSq + 0.1);
        const falloff = Math.exp(-distSq / (node.radius * node.radius * 1.45));

        if (node.kind === 'repulsor') {
          const rep = (node.strength * 7.0 * falloff) / (distSq + 0.35);
          ax -= dx * invDist * rep;
          ay -= dy * invDist * rep;
          az -= dz * invDist * rep;
        } else {
          const pull = node.strength * 3.5 * falloff * invDist;
          const swirl = node.spin * 3.6 * falloff * invDist;
          ax += dx * pull - dz * swirl;
          ay += dy * pull;
          az += dz * pull + dx * swirl;
        }
      }

      vx = (vx + ax * dt) * damp;
      vy = (vy + ay * dt) * damp;
      vz = (vz + az * dt) * damp;

      px += vx * dt;
      py += vy * dt;
      pz += vz * dt;

      ps[b] = px;
      ps[b + 1] = py;
      ps[b + 2] = pz;
      ps[b + 3] = Math.hypot(vx, vy, vz);

      vl[b] = vx;
      vl[b + 1] = vy;
      vl[b + 2] = vz;
      vl[b + 3] = life;
    }

    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clearColor(0.024, 0.035, 0.065, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, camera.viewProjMatrix);
    gl.uniform1f(this.uPointSize, scene.globals.pointSize);
    gl.uniform1f(this.uPrimaryHue, scene.globals.primaryHue);
    gl.uniform1f(this.uSecondaryHue, scene.globals.secondaryHue);

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, ps.subarray(0, count * 4));
    gl.drawArrays(gl.POINTS, 0, count);
    gl.bindVertexArray(null);

    return count;
  }

  public destroy(): void {
    this.gl.deleteBuffer(this.vbo);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.program);
  }
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string,
): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}
