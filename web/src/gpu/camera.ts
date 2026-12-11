import type { Vec3 } from '@shared/types/scene.js';

export interface ProjectedScreenPoint {
  sx: number;
  sy: number;
  ndcZ: number;
  visible: boolean;
}

/**
 * Zero-allocation Column-Major 4x4 Matrix & Spherical 3D Orbit Camera math
 * compatible directly with WGSL `mat4x4<f32>` and WebGL2 `uniformMatrix4fv`.
 */
export class OrbitCamera3D {
  public yaw = 0.62;
  public pitch = 0.36;
  public distance = 15.5;
  public target: Vec3 = [0, 0, 0];
  public fovRad = (52 * Math.PI) / 180;
  public near = 0.15;
  public far = 120.0;

  public readonly viewMatrix = new Float32Array(16);
  public readonly projMatrix = new Float32Array(16);
  public readonly viewProjMatrix = new Float32Array(16);

  public readonly eyePos: Vec3 = [0, 0, 15.5];
  public readonly rightVec: Vec3 = [1, 0, 0];
  public readonly upVec: Vec3 = [0, 1, 0];
  public readonly forwardVec: Vec3 = [0, 0, -1];

  public rotate(deltaYaw: number, deltaPitch: number): void {
    this.yaw += deltaYaw;
    const limit = Math.PI * 0.485;
    this.pitch = Math.max(-limit, Math.min(limit, this.pitch + deltaPitch));
  }

  public zoom(factor: number): void {
    this.distance = Math.max(3.5, Math.min(48.0, this.distance * factor));
  }

  public pan(screenDx: number, screenDy: number, viewportHeight: number): void {
    const scale = (2 * this.distance * Math.tan(this.fovRad * 0.5)) / Math.max(1, viewportHeight);
    this.target[0] -= (this.rightVec[0] * screenDx - this.upVec[0] * screenDy) * scale;
    this.target[1] -= (this.rightVec[1] * screenDx - this.upVec[1] * screenDy) * scale;
    this.target[2] -= (this.rightVec[2] * screenDx - this.upVec[2] * screenDy) * scale;
  }

  public reset(): void {
    this.yaw = 0.62;
    this.pitch = 0.36;
    this.distance = 15.5;
    this.target = [0, 0, 0];
  }

  /**
   * Recomputes `eyePos`, basis vectors, `viewMatrix`, `projMatrix` (WebGPU `[0, 1]` Z clip),
   * and `viewProjMatrix`.
   */
  public updateMatrices(aspect: number): void {
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);

    this.eyePos[0] = this.target[0] + this.distance * cosP * sinY;
    this.eyePos[1] = this.target[1] + this.distance * sinP;
    this.eyePos[2] = this.target[2] + this.distance * cosP * cosY;

    // Forward = normalize(target - eye)
    let fx = this.target[0] - this.eyePos[0];
    let fy = this.target[1] - this.eyePos[1];
    let fz = this.target[2] - this.eyePos[2];
    const fLen = Math.hypot(fx, fy, fz) || 1;
    fx /= fLen;
    fy /= fLen;
    fz /= fLen;
    this.forwardVec[0] = fx;
    this.forwardVec[1] = fy;
    this.forwardVec[2] = fz;

    // Right = normalize(cross(forward, worldUp=[0,1,0]))
    let rx = -fz;
    let ry = 0;
    let rz = fx;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    rx /= rLen;
    ry /= rLen;
    rz /= rLen;
    this.rightVec[0] = rx;
    this.rightVec[1] = ry;
    this.rightVec[2] = rz;

    // Up = cross(right, forward)
    const ux = ry * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - ry * fx;
    this.upVec[0] = ux;
    this.upVec[1] = uy;
    this.upVec[2] = uz;

    // Column-major LookAt View Matrix
    const vm = this.viewMatrix;
    vm[0] = rx;
    vm[1] = ux;
    vm[2] = -fx;
    vm[3] = 0;

    vm[4] = ry;
    vm[5] = uy;
    vm[6] = -fy;
    vm[7] = 0;

    vm[8] = rz;
    vm[9] = uz;
    vm[10] = -fz;
    vm[11] = 0;

    vm[12] = -(rx * this.eyePos[0] + ry * this.eyePos[1] + rz * this.eyePos[2]);
    vm[13] = -(ux * this.eyePos[0] + uy * this.eyePos[1] + uz * this.eyePos[2]);
    vm[14] = fx * this.eyePos[0] + fy * this.eyePos[1] + fz * this.eyePos[2];
    vm[15] = 1;

    // Column-major Perspective Matrix (ZO depth [0..1] compatible with WebGPU & WebGL clip)
    const f = 1.0 / Math.tan(this.fovRad * 0.5);
    const nf = 1.0 / (this.near - this.far);
    const pm = this.projMatrix;
    pm.fill(0);
    pm[0] = f / Math.max(0.1, aspect);
    pm[5] = f;
    pm[10] = this.far * nf;
    pm[11] = -1;
    pm[14] = this.near * this.far * nf;

    multiplyMat4(this.viewProjMatrix, pm, vm);
  }

  /**
   * Projects a 3D world position onto 2D CSS pixel coordinates inside `[0..width, 0..height]`.
   */
  public projectWorldToScreen(pos: Vec3, width: number, height: number): ProjectedScreenPoint {
    const m = this.viewProjMatrix;
    const x = pos[0];
    const y = pos[1];
    const z = pos[2];

    const clipX = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const clipY = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    const clipZ = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const clipW = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;

    if (clipW <= 0.05) {
      return { sx: -9999, sy: -9999, ndcZ: 2, visible: false };
    }

    const ndcX = clipX / clipW;
    const ndcY = clipY / clipW;
    const ndcZ = clipZ / clipW;

    const sx = (ndcX * 0.5 + 0.5) * width;
    const sy = (-ndcY * 0.5 + 0.5) * height;
    const visible = ndcX >= -1.25 && ndcX <= 1.25 && ndcY >= -1.25 && ndcY <= 1.25 && ndcZ >= 0 && ndcZ <= 1.0;

    return { sx, sy, ndcZ, visible };
  }

  /**
   * Maps a 2D pixel drag `(screenDx, screenDy)` onto a 3D world translation vector parallel
   * to the camera's view plane at `anchorWorld`'s depth—used for interactive 3D gizmo sculpting.
   */
  public screenDeltaToWorldOffset(
    screenDx: number,
    screenDy: number,
    anchorWorld: Vec3,
    viewportHeight: number,
  ): Vec3 {
    const dxEye = anchorWorld[0] - this.eyePos[0];
    const dyEye = anchorWorld[1] - this.eyePos[1];
    const dzEye = anchorWorld[2] - this.eyePos[2];
    const depth = Math.max(
      1.0,
      dxEye * this.forwardVec[0] + dyEye * this.forwardVec[1] + dzEye * this.forwardVec[2],
    );
    const worldPerPixel = (2 * depth * Math.tan(this.fovRad * 0.5)) / Math.max(1, viewportHeight);

    return [
      (this.rightVec[0] * screenDx - this.upVec[0] * screenDy) * worldPerPixel,
      (this.rightVec[1] * screenDx - this.upVec[1] * screenDy) * worldPerPixel,
      (this.rightVec[2] * screenDx - this.upVec[2] * screenDy) * worldPerPixel,
    ];
  }

  /**
   * Intersects a 2D cursor screen point with the camera-facing focal plane passing through `target`
   * so remote peers see your live 3D spatial pointer beacon in world coordinates!
   */
  public screenPointToFocalWorld(
    sx: number,
    sy: number,
    width: number,
    height: number,
  ): Vec3 {
    const ndcX = (sx / Math.max(1, width)) * 2 - 1;
    const ndcY = 1 - (sy / Math.max(1, height)) * 2;
    const aspect = Math.max(0.1, width / Math.max(1, height));
    const halfH = this.distance * Math.tan(this.fovRad * 0.5);
    const halfW = halfH * aspect;

    return [
      Number((this.target[0] + this.rightVec[0] * ndcX * halfW + this.upVec[0] * ndcY * halfH).toFixed(3)),
      Number((this.target[1] + this.rightVec[1] * ndcX * halfW + this.upVec[1] * ndcY * halfH).toFixed(3)),
      Number((this.target[2] + this.rightVec[2] * ndcX * halfW + this.upVec[2] * ndcY * halfH).toFixed(3)),
    ];
  }
}

function multiplyMat4(out: Float32Array, a: Float32Array, b: Float32Array): void {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!;
    const b1 = b[col * 4 + 1]!;
    const b2 = b[col * 4 + 2]!;
    const b3 = b[col * 4 + 3]!;

    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
}
