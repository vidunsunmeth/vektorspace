/**
 * Custom WGSL Compute & Instanced Additive Energy Render Shaders for VektorSpace.
 *
 * WebGPU Spec Compliance Note:
 * `var<storage, read_write>` is permitted ONLY in `@compute` stages (`GPUShaderStage.COMPUTE`),
 * whereas `@vertex` stages require `var<storage, read>` (`read-only-storage`).
 * We therefore expose dedicated entry points / bind layouts (`cs_main` vs `vs_main`/`fs_main`)
 * bound to the exact same 4.19 MB VRAM `GPUBuffer` with zero buffer-to-buffer copies.
 */
export const VEKTORSPACE_COMPUTE_WGSL = /* wgsl */ `
struct Particle {
  posLife : vec4<f32>,
  velSeed : vec4<f32>,
};

struct ForceNodeGpu {
  posKind : vec4<f32>,
  params  : vec4<f32>,
};

struct SimUniforms {
  viewProj     : mat4x4<f32>,
  camRightSize : vec4<f32>,
  camUpCount   : vec4<f32>,
  simParams    : vec4<f32>,
  styleParams  : vec4<f32>,
};

@group(0) @binding(0) var<uniform> u : SimUniforms;
@group(0) @binding(1) var<storage, read_write> particles : array<Particle>;
@group(0) @binding(2) var<storage, read> forceNodes : array<ForceNodeGpu>;

fn hash31(p : vec3<f32>) -> f32 {
  var p3 = fract(p * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn valueNoise3D(x : vec3<f32>) -> f32 {
  let i = floor(x);
  let f = fract(x);
  let u_interp = f * f * (3.0 - 2.0 * f);

  let n000 = hash31(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = hash31(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = hash31(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = hash31(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = hash31(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = hash31(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = hash31(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = hash31(i + vec3<f32>(1.0, 1.0, 1.0));

  let nx00 = mix(n000, n100, u_interp.x);
  let nx10 = mix(n010, n110, u_interp.x);
  let nx01 = mix(n001, n101, u_interp.x);
  let nx11 = mix(n011, n111, u_interp.x);

  let nxy0 = mix(nx00, nx10, u_interp.y);
  let nxy1 = mix(nx01, nx11, u_interp.y);

  return mix(nxy0, nxy1, u_interp.z) * 2.0 - 1.0;
}

fn potentialVec3(p : vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    valueNoise3D(p),
    valueNoise3D(p + vec3<f32>(31.416, -47.853, 12.793)),
    valueNoise3D(p + vec3<f32>(-93.185, 15.732, 68.419))
  );
}

fn curlNoise3D(p : vec3<f32>) -> vec3<f32> {
  let e = 0.08;
  let dx = vec3<f32>(e, 0.0, 0.0);
  let dy = vec3<f32>(0.0, e, 0.0);
  let dz = vec3<f32>(0.0, 0.0, e);

  let p_x0 = potentialVec3(p - dx);
  let p_x1 = potentialVec3(p + dx);
  let p_y0 = potentialVec3(p - dy);
  let p_y1 = potentialVec3(p + dy);
  let p_z0 = potentialVec3(p - dz);
  let p_z1 = potentialVec3(p + dz);

  let x = (p_y1.z - p_y0.z) - (p_z1.y - p_z0.y);
  let y = (p_z1.x - p_z0.x) - (p_x1.z - p_x0.z);
  let z = (p_x1.y - p_x0.y) - (p_y1.x - p_y0.x);

  return vec3<f32>(x, y, z) / (2.0 * e);
}

@compute @workgroup_size(256)
fn cs_main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let activeCount = u32(u.camUpCount.w);
  if (idx >= activeCount) {
    return;
  }

  var p = particles[idx];
  var pos = p.posLife.xyz;
  var life = p.posLife.w;
  var vel = p.velSeed.xyz;
  let seed = p.velSeed.w;

  let dt = u.simParams.x;
  let time = u.simParams.y;
  let turbulence = u.simParams.z;
  let noiseScale = u.simParams.w;
  let damping = u.styleParams.x;
  let nodeCount = u32(u.styleParams.w);

  var accel = curlNoise3D(pos * noiseScale + vec3<f32>(0.0, time * 0.14, time * 0.09)) * turbulence * 3.4;

  for (var i : u32 = 0u; i < nodeCount; i = i + 1u) {
    let fnNode = forceNodes[i];
    if (fnNode.params.w < 0.5) {
      continue;
    }

    let center = fnNode.posKind.xyz;
    let kind = i32(round(fnNode.posKind.w));
    let strength = fnNode.params.x;
    let radius = max(0.35, fnNode.params.y);
    let spin = fnNode.params.z;

    let delta = center - pos;
    let distSq = dot(delta, delta);
    let dist = sqrt(distSq + 0.08);
    let dir = delta / dist;
    let falloff = exp(-distSq / (radius * radius * 1.45));

    if (kind == 0) {
      accel += dir * (strength * 4.2 * falloff);
      let tangent = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), dir) + vec3<f32>(0.0001));
      accel += tangent * (spin * 1.8 * falloff);
    } else if (kind == 1) {
      let axis = vec3<f32>(0.15, 1.0, 0.1);
      let swirl = normalize(cross(axis, delta) + vec3<f32>(0.0001));
      accel += dir * (strength * 2.4 * falloff) + swirl * (spin * 4.6 * falloff);
    } else if (kind == 2) {
      let shield = strength * 7.5 / (distSq + 0.35);
      accel -= dir * shield * falloff;
    } else {
      let rel = pos - center;
      let ringR = radius * 0.68;
      let radialXZ = vec2<f32>(rel.x, rel.z);
      let rLen = max(0.05, length(radialXZ));
      let closestOnRing = vec3<f32>((radialXZ.x / rLen) * ringR, 0.0, (radialXZ.y / rLen) * ringR);
      let toRing = closestOnRing - rel;
      let ringFalloff = exp(-dot(toRing, toRing) / (radius * radius * 0.8));
      let azim = vec3<f32>(-radialXZ.y / rLen, 0.0, radialXZ.x / rLen);
      accel += toRing * (strength * 3.1 * ringFalloff) + azim * (spin * 3.8 * ringFalloff);
    }
  }

  let rOrigin = length(pos);
  if (rOrigin > 18.0) {
    accel -= (pos / rOrigin) * ((rOrigin - 18.0) * 2.5);
  }

  vel = (vel + accel * dt) * pow(damping, dt * 60.0);
  let speed = length(vel);
  if (speed > 26.0) {
    vel = (vel / speed) * 26.0;
  }
  pos += vel * dt;
  life -= dt * (0.075 + seed * 0.09);

  if (life <= 0.0 || rOrigin > 34.0) {
    let theta = fract(seed * 43758.5453 + time * 0.37) * 6.2831853;
    let phi = acos(2.0 * fract(seed * 19131.71 + time * 0.73) - 1.0);
    let rad = 1.4 + 4.8 * pow(fract(seed * 9173.13 + time * 0.19), 0.3333);
    pos = vec3<f32>(
      rad * sin(phi) * cos(theta),
      rad * cos(phi) * 0.65,
      rad * sin(phi) * sin(theta)
    );
    vel = vec3<f32>(-sin(theta), 0.15, cos(theta)) * 1.4;
    life = 0.75 + 0.25 * fract(seed * 73.19);
  }

  particles[idx].posLife = vec4<f32>(pos, life);
  particles[idx].velSeed = vec4<f32>(vel, seed);
}
`;

export const VEKTORSPACE_RENDER_WGSL = /* wgsl */ `
struct Particle {
  posLife : vec4<f32>,
  velSeed : vec4<f32>,
};

struct SimUniforms {
  viewProj     : mat4x4<f32>,
  camRightSize : vec4<f32>,
  camUpCount   : vec4<f32>,
  simParams    : vec4<f32>,
  styleParams  : vec4<f32>,
};

@group(0) @binding(0) var<uniform> u : SimUniforms;
@group(0) @binding(1) var<storage, read> particles : array<Particle>;

struct VertexOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) uv            : vec2<f32>,
  @location(1) color         : vec4<f32>,
};

fn hsv2rgb(hDeg : f32, s : f32, v : f32) -> vec3<f32> {
  let h = fract(hDeg / 360.0) * 6.0;
  let c = v * s;
  let hMod2 = h - 2.0 * floor(h * 0.5);
  let x = c * (1.0 - abs(hMod2 - 1.0));
  let m = v - c;
  var rgb = vec3<f32>(0.0);
  if (h < 1.0) { rgb = vec3<f32>(c, x, 0.0); }
  else if (h < 2.0) { rgb = vec3<f32>(x, c, 0.0); }
  else if (h < 3.0) { rgb = vec3<f32>(0.0, c, x); }
  else if (h < 4.0) { rgb = vec3<f32>(0.0, x, c); }
  else if (h < 5.0) { rgb = vec3<f32>(x, 0.0, c); }
  else { rgb = vec3<f32>(c, 0.0, x); }
  return rgb + vec3<f32>(m);
}

@vertex
fn vs_main(
  @builtin(vertex_index) vIdx : u32,
  @builtin(instance_index) iIdx : u32
) -> VertexOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );

  let corner = quad[vIdx];
  let p = particles[iIdx];
  let pos = p.posLife.xyz;
  let life = clamp(p.posLife.w, 0.0, 1.0);
  let speed = length(p.velSeed.xyz);

  let sizeWorld = u.camRightSize.w * 0.012 * (0.65 + min(1.35, speed * 0.09));
  let worldPos = pos + (u.camRightSize.xyz * corner.x + u.camUpCount.xyz * corner.y) * sizeWorld;

  let speedNorm = clamp(speed / 12.5, 0.0, 1.0);
  let hue = mix(u.styleParams.y, u.styleParams.z, speedNorm);
  let sat = mix(0.92, 0.52, speedNorm * speedNorm);
  let baseRgb = hsv2rgb(hue, sat, 1.0);

  // Density-calibrated energy normalization: prevents additive blowout at 65K–131K particles
  // so individual vortex filaments and curl-noise tendrils stay razor-sharp!
  let densityNorm = clamp(32.0 / sqrt(max(4096.0, u.camUpCount.w)), 0.085, 0.32);
  let alpha = sin(life * 3.14159) * densityNorm * (0.55 + 0.65 * speedNorm);

  var out : VertexOut;
  out.clipPos = u.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = corner;
  out.color = vec4<f32>(baseRgb, alpha);
  return out;
}

@fragment
fn fs_main(in : VertexOut) -> @location(0) vec4<f32> {
  let rSq = dot(in.uv, in.uv);
  if (rSq > 1.0) {
    discard;
  }
  let glow = exp(-rSq * 4.2);
  return vec4<f32>(in.color.rgb * glow * in.color.a, 1.0);
}
`;
