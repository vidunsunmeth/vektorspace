/**
 * Custom WGSL Compute & Instanced Additive Energy Render Shaders for VektorSpace.
 *
 * Compute Pass (`@compute @workgroup_size(256)`):
 *   - Evaluates divergence-free 3D Curl Noise (`curl = ∇ × Ψ`) via finite-difference potential fields
 *   - Integrates up to 16 concurrent spatial force primitives:
 *       kind 0: Softened Plummer Gravitational Attractor
 *       kind 1: Helical Tangential Vortex Well
 *       kind 2: Inverse-Square Magnetic Repulsor Shield
 *       kind 3: Harmonic Orbital Torus Ring
 *   - Updates 131,072 particle state vectors directly in GPU VRAM with zero CPU readback.
 */
export const VEKTORSPACE_WGSL_SHADER = /* wgsl */ `
struct Particle {
  posLife : vec4<f32>, // xyz = world position, w = normalized remaining life [0..1]
  velSeed : vec4<f32>, // xyz = velocity vector, w = immutable random seed [0..1]
};

struct ForceNodeGpu {
  posKind : vec4<f32>, // xyz = position, w = kind (0=attractor, 1=vortex, 2=repulsor, 3=torus)
  params  : vec4<f32>, // x = strength, y = radius, z = spin, w = active (1.0 or 0.0)
};

struct SimUniforms {
  viewProj     : mat4x4<f32>,
  camRightSize : vec4<f32>, // xyz = camera right basis, w = pointSize
  camUpCount   : vec4<f32>, // xyz = camera up basis, w = activeParticleCount
  simParams    : vec4<f32>, // x = dt, y = elapsedSec, z = turbulence, w = noiseScale
  styleParams  : vec4<f32>, // x = damping, y = primaryHueDeg, z = secondaryHueDeg, w = forceNodeCount
};

@group(0) @binding(0) var<uniform> u : SimUniforms;
@group(0) @binding(1) var<storage, read_write> particles : array<Particle>;
@group(0) @binding(2) var<storage, read> forceNodes : array<ForceNodeGpu>;

// Fast 3D hash-based value noise for analytic curl field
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

  // 1. Divergence-free 3D Curl-Noise Acceleration
  var accel = curlNoise3D(pos * noiseScale + vec3<f32>(0.0, time * 0.14, time * 0.09)) * turbulence * 3.4;

  // 2. Superpose all active Spatial Force-Field Nodes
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
      // Softened Plummer Gravitational Attractor + subtle orbital spin
      accel += dir * (strength * 4.2 * falloff);
      let tangent = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), dir) + vec3<f32>(0.0001));
      accel += tangent * (spin * 1.8 * falloff);
    } else if (kind == 1) {
      // Helical Vortex Well
      let axis = vec3<f32>(0.15, 1.0, 0.1);
      let swirl = normalize(cross(axis, delta) + vec3<f32>(0.0001));
      accel += dir * (strength * 2.4 * falloff) + swirl * (spin * 4.6 * falloff);
    } else if (kind == 2) {
      // Inverse-Square Magnetic Repulsor Shield
      let shield = strength * 7.5 / (distSq + 0.35);
      accel -= dir * shield * falloff;
    } else {
      // Harmonic Orbital Torus Ring (pulls toward ring radius = radius * 0.68 in XZ plane around center)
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

  // Gentle spherical containment boundary beyond r = 18
  let rOrigin = length(pos);
  if (rOrigin > 18.0) {
    accel -= (pos / rOrigin) * ((rOrigin - 18.0) * 2.5);
  }

  // Symplectic velocity + position step
  vel = (vel + accel * dt) * pow(damping, dt * 60.0);
  let speed = length(vel);
  if (speed > 26.0) {
    vel = (vel / speed) * 26.0;
  }
  pos += vel * dt;
  life -= dt * (0.075 + seed * 0.09);

  // Stochastic respawn on life depletion or NaN escape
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

// ----------------------------------------------------------------------------
// Instanced Camera-Facing Energy Billboard Vertex & Fragment Shaders
// ----------------------------------------------------------------------------
struct VertexOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) uv            : vec2<f32>,
  @location(1) color         : vec4<f32>,
};

fn hsv2rgb(hDeg : f32, s : f32, v : f32) -> vec3<f32> {
  let h = fract(hDeg / 360.0) * 6.0;
  let c = v * s;
  let x = c * (1.0 - abs((h % 2.0) - 1.0));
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

  let sizeWorld = u.camRightSize.w * 0.022 * (0.65 + min(1.5, speed * 0.11));
  let worldPos = pos + (u.camRightSize.xyz * corner.x + u.camUpCount.xyz * corner.y) * sizeWorld;

  let speedNorm = clamp(speed / 12.0, 0.0, 1.0);
  let hue = mix(u.styleParams.y, u.styleParams.z, speedNorm);
  let sat = mix(0.84, 0.42, speedNorm * speedNorm);
  let baseRgb = hsv2rgb(hue, sat, 1.0);
  let alpha = sin(life * 3.14159) * (0.42 + 0.45 * speedNorm);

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
  let glow = exp(-rSq * 3.2);
  return vec4<f32>(in.color.rgb * glow, in.color.a * glow);
}
`;
