// The page's shaders. The paint is the game's: Tools/pf_materials.py, M_PF_Surface (FINISH_CODE) and M_PF_Hull (HULL_CODE),
// carried over layer by layer. What the game reads from its texture maps (plate seams, rivets, planks, grain) is drawn
// here by the same measures as the maps in Tools/Textures/make_textures.py, so the page needs no pictures.
"use strict";
const GLSL = {};

// --- Shared: frame values, noise, sky light, shadows, the light on a surface ------------------------------------------
GLSL.head = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp samplerCube; precision highp sampler2DShadow;
uniform Frame {
  mat4 uVP; mat4 uShA; mat4 uShB;
  vec4 uEye;      // xyz; w: metres one pixel covers at 1 m
  vec4 uSun;      // direction to the sun; w: the sea is on
  vec4 uSunCol;   // rgb; w: weathering 0..1
  vec4 uTime;     // seconds, wave height scale, is an aircraft, haze distance
  vec4 uShInfoA;  // texel size in metres, depth range in metres, map units a metre across and up (0: no map)
  vec4 uShInfoB;
  vec4 uSH[9];
  vec4 uWave[7];  // kx, kz, angular speed, height
  vec4 uBox0; vec4 uBox1;  // the ship's box, low and high corners; w: floor height, length
  vec4 uFlags;    // welded, planks athwart, strips modelled, shell: 1 wood, 2 a submarine's
  vec4 uBody;     // light coming up out of the water; w: exposure
  vec4 uView;     // width, height, quality, reflection on
  vec4 uHawse;    // the hawse pipes: z, height over the water, 1 when the model says where they are
};
#define PI 3.14159265
float sat(float x) { return clamp(x, 0.0, 1.0); }
vec3 sat3(vec3 x) { return clamp(x, 0.0, 1.0); }
`;

GLSL.waves = `
float waveH(vec2 p) {
  float h = 0.0;
  for (int i = 0; i < 7; i++) h += uWave[i].w * sin(dot(uWave[i].xy, p) - uWave[i].z * uTime.x + float(i) * 1.7);
  return h * uTime.y;
}
`;

GLSL.light = `
uniform sampler3D uNoise; uniform samplerCube uEnv;
uniform sampler2DShadow uShadA; uniform sampler2D uRawA; uniform sampler2DShadow uShadB; uniform sampler2D uRawB;

vec3 irradiance(vec3 n) {   // the sky's and the sea's light on a surface facing n, over pi
  return max(vec3(0.0), uSH[0].rgb + uSH[1].rgb * n.y + uSH[2].rgb * n.z + uSH[3].rgb * n.x + uSH[4].rgb * (n.x * n.y) + uSH[5].rgb * (n.y * n.z)
    + uSH[6].rgb * (3.0 * n.z * n.z - 1.0) + uSH[7].rgb * (n.x * n.z) + uSH[8].rgb * (n.x * n.x - n.y * n.y));
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

float shadowIn(sampler2DShadow cmp, sampler2D raw, vec3 q, vec4 info, int taps) {
  float bias = info.x / info.y * 0.8;
  float a0 = ign(gl_FragCoord.xy) * 6.2831853, sum = 0.0, n = 0.0;
  // How far above the surface the thing that shades it stands: the sun is wide, so a far edge is a soft one.
  vec2 search = 0.35 * info.zw;
  for (int i = 0; i < 7; i++) {
    float r = sqrt(float(i) / 6.0), a = float(i) * 2.39996 + a0;
    float d = textureLod(raw, q.xy + vec2(cos(a), sin(a)) * r * search, 0.0).r;
    if (d < q.z - bias) { sum += d; n += 1.0; }
  }
  if (n < 0.5) return 1.0;
  float gap = (q.z - sum / n) * info.y;                             // metres
  float w = clamp(gap * 0.022, info.x * 0.9, 0.9);                  // half the penumbra, metres
  vec2 rad = w * info.zw; float s = 0.0;
  for (int i = 0; i < taps; i++) {
    float r = sqrt((float(i) + 0.5) / float(taps)), a = float(i) * 2.39996 + a0;
    s += textureLod(cmp, vec3(q.xy + vec2(cos(a), sin(a)) * r * rad, q.z - bias), 0.0);
  }
  return s / float(taps);
}
float sunlight(vec3 P, vec3 N) {
  int taps = uView.z > 0.5 ? 14 : 7;
  if (uShInfoB.z > 0.0) {
    vec3 q = (uShB * vec4(P + N * uShInfoB.x * 1.6, 1.0)).xyz * 0.5 + 0.5;
    vec2 e = min(q.xy, 1.0 - q.xy);
    q.z = min(q.z, 1.0);
    if (min(e.x, e.y) > 0.01) return shadowIn(uShadB, uRawB, q, uShInfoB, taps);
  }
  vec3 q = (uShA * vec4(P + N * uShInfoA.x * 1.6, 1.0)).xyz * 0.5 + 0.5;
  vec2 e = min(q.xy, 1.0 - q.xy);
  q.z = min(q.z, 1.0);
  if (uShInfoA.z <= 0.0 || min(e.x, e.y) < 0.001) return 1.0;
  return shadowIn(uShadA, uRawA, q, uShInfoA, taps);
}

float dGGX(float nh, float a) { float a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
float vSmith(float nv, float nl, float a) {
  float a2 = a * a;
  return 0.5 / max(nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2), 1e-5);
}
vec3 envSpec(vec3 f0, float rough, float nv) {   // Karis's fit of the environment part
  vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  vec2 ab = vec2(-1.04, 1.04) * a + r.zw;
  return f0 * ab.x + ab.y;
}
vec3 lit(vec3 base, float rough, float metal, vec3 N, vec3 NG, vec3 V, vec3 P, float ao, float spec) {
  vec3 L = uSun.xyz;
  float nl = dot(N, L), nv = max(dot(N, V), 0.02);
  vec3 f0 = mix(vec3(0.08 * spec), base, metal), dif = base * (1.0 - metal);
  float a = max(rough * rough, 0.004);
  vec3 c = vec3(0.0);
  if (nl > 0.0 && uSunCol.g > 0.0) {
    float sh = sunlight(P, NG) * mix(1.0, ao, 0.35) * smoothstep(-0.06, 0.08, dot(NG, L));
    vec3 H = normalize(L + V);
    float nh = sat(dot(N, H)), vh = sat(dot(V, H));
    vec3 F = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
    c += uSunCol.rgb * nl * sh * (dif * (1.0 - F) + PI * F * min(dGGX(nh, a) * vSmith(nv, nl, a), 24.0));
  }
  // Shut in corners lose the sky's light, less so on bright paint, which throws it about.
  vec3 occ = vec3(ao) / max(vec3(1.0) - base * 0.55 * (1.0 - ao), vec3(0.3));
  c += irradiance(N) * dif * occ;
  vec3 R = reflect(-V, N);
  float so = sat(pow(nv + ao, exp2(-16.0 * a - 1.0)) - 1.0 + ao);
  c += textureLod(uEnv, normalize(mix(R, N, a * 0.6)), rough * 5.0).rgb * envSpec(f0, rough, nv) * so;
  return c;
}
`;

// --- The ship ---------------------------------------------------------------------------------------------------------
GLSL.shipVS = `
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aAo; layout(location=2) in vec2 aOct; layout(location=3) in vec2 aMisc;
layout(location=4) in vec4 iX; layout(location=5) in vec4 iY; layout(location=6) in vec4 iZ; layout(location=7) in vec4 iSeed;
uniform vec3 uLo; uniform vec3 uSize; uniform sampler2D uPal; uniform vec4 uMirror;
out vec3 vP; out vec3 vL; out vec3 vN; out vec3 vLN; out vec3 vAo; flat out vec4 vM0; flat out vec4 vM1; flat out vec4 vM2; flat out vec4 vM3; flat out vec4 vSeed;
flat out vec3 vRx; flat out vec3 vRy; flat out vec3 vRz;
void main() {
  vec3 p = uLo + aPos * uSize;
  vec2 o = aOct * 2.0 - 1.0;
  vec3 n = vec3(o, 1.0 - abs(o.x) - abs(o.y));
  if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  n = normalize(n);
  vec4 h = vec4(p, 1.0);
  vP = vec3(dot(iX, h), dot(iY, h), dot(iZ, h));
  vN = vec3(dot(iX.xyz, n), dot(iY.xyz, n), dot(iZ.xyz, n));
  vRx = vec3(iX.x, iY.x, iZ.x); vRy = vec3(iX.y, iY.y, iZ.y); vRz = vec3(iX.z, iY.z, iZ.z);
  vL = p; vLN = n;
  float c = aMisc.x * aMisc.x * 200.0 / 65025.0;
  vAo = vec3(aAo, c);
  int m = int(aMisc.y + 0.5);
  vM0 = texelFetch(uPal, ivec2(0, m), 0); vM1 = texelFetch(uPal, ivec2(1, m), 0);
  vM2 = texelFetch(uPal, ivec2(2, m), 0); vM3 = texelFetch(uPal, ivec2(3, m), 0);
  vSeed = iSeed;
  vec3 q = vP; q.y *= uMirror.x;
  gl_Position = uVP * vec4(q, 1.0);
}
`;

GLSL.paint = `
in vec3 vP; in vec3 vL; in vec3 vN; in vec3 vLN; in vec3 vAo; flat in vec4 vM0; flat in vec4 vM1; flat in vec4 vM2; flat in vec4 vM3; flat in vec4 vSeed;
flat in vec3 vRx; flat in vec3 vRy; flat in vec3 vRz;
layout(location=0) out vec4 oCol;
uniform vec3 uLo; uniform vec3 uSize; uniform vec4 uMirror;   // y: how solid the ship is drawn
float gPx;      // metres a pixel covers here
float lod(float f) { return max(0.0, log2(max(gPx * f, 1e-5)) + 0.6); }
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
// The game's value noise, read from a table; fr: how many steps of it go into a metre, for the blur far away.
vec4 n4(vec3 x, float fr) { vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f); return textureLod(uNoise, (i + f + 0.5) / 64.0, lod(fr)); }
float n1(vec3 x, float fr) { return n4(x, fr).r; }
const mat3 ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
float fb(vec3 p, float fr) {
  float a = 0.0, w = 0.5;
  int k = uView.z > 0.5 ? 4 : 3;
  for (int o = 0; o < k; o++) { a += w * n1(p, fr); p = p * ROT * 2.03; fr *= 2.03; w *= 0.5; }
  return a / (k == 4 ? 0.9375 : 0.875);
}
// A line of half width w at distance d, blurred to the pixel.
float ln(float d, float w) { float a = max(gPx, 1e-4); return clamp((w - abs(d)) / a + 0.5, 0.0, 1.0) * min(1.0, 2.0 * w / a); }
// The slope of a groove or a ridge of half width w: for bending the normal.
float ridge(float d, float w) { float t = d / w; return abs(t) < 1.0 ? -2.0 * t * (1.0 - t * t) * 1.5 : 0.0; }
float seen(float w) { return 1.0 - smoothstep(0.35, 1.3, gPx / w); }
float near0(float x) { return x - floor(x + 0.5); }          // distance to the nearest whole number
`;

GLSL.shipMain = `
void main() {
#ifdef REFLECT
  if (vP.y < 0.0) discard;
  vec3 V = vec3(uEye.x, -uEye.y, uEye.z) - vP;    // the eye under the mirror
#else
  vec3 V = uEye.xyz - vP;
#endif
  float dist = length(V); V /= dist;
  vec3 GN = normalize(vLN), NW = normalize(vN);
#ifdef REFLECT
  float turn = dot(NW, V) < 0.0 ? -1.0 : 1.0;
#else
  float turn = (!gl_FrontFacing && dot(NW, V) < 0.0) ? -1.0 : 1.0;   // a back face turns its normal to the eye
#endif
  float nvg = abs(dot(NW, V));
  gPx = dist * uEye.w / sqrt(max(nvg, 0.12));
#ifdef HULL
  // The shell is painted in the ship's own measures, so a bow door or a ramp takes the boot topping where the ship does.
  GN = NW;
  vec3 GP = vP;
#else
  vec3 GP = vL;
#endif
  vec3 col = vM0.rgb, bump = vec3(0.0);
  float rough = 0.6, metal = 0.0, spec = 0.5, occ = vAo.x, wx = uSunCol.w;
#ifdef REFLECT
  rough = 0.7;
#else
  paint(GP, GN, col, rough, metal, spec, bump);
#endif
  bump -= dot(bump, GN) * GN;
  vec3 nl = normalize(GN - bump);
#ifdef HULL
  vec3 N = nl * turn;
#else
  vec3 N = normalize(mat3(vRx, vRy, vRz) * nl) * turn;
#endif
  if (dot(N, V) < 0.0) N = normalize(N - V * dot(N, V) * 1.02);
  vec3 c = lit(col, clamp(rough, 0.05, 1.0), sat(metal), N, NW * turn, V, vP, occ, spec);
#ifndef REFLECT
  // Under the surface the water takes the light, the red first.
  if (uSun.w > 0.5) {
    float dw = waveH(vP.xz) - vP.y;
    if (dw > 0.0) {
      float path = dw * (1.0 + 0.75 / max(V.y, 0.35));
      c = mix(uBody.rgb, c * exp(-dw * vec3(0.45, 0.16, 0.13)), exp(-path * 0.95));
    }
  }
#endif
  // The ship as glass: thin where one looks straight through her side, denser along her edges.
  oCol = uMirror.y < 1.0 ? vec4(mix(c, vec3(0.75), 0.25), 1.0) * (uMirror.y + (0.8 - uMirror.y) * pow(1.0 - nvg, 2.0)) : vec4(c, 1.0);
}
`;

// The hull's paint, M_PF_Hull. GP: metres from the ship's middle at the waterline, bow -z, up +y.
GLSL.hullPaint = `
uniform sampler2D uHull;
void paint(vec3 GP, vec3 GN, inout vec3 col, inout float r, inout float metal, inout float spec, inout vec3 bump) {
  vec3 Paint = col;
  float wx = uSunCol.w, y = GP.y, px = gPx;
  const float BootLow = -0.45, BootHigh = 0.6;
  bool wood = abs(uFlags.w - 1.0) < 0.5, body = true;
  float along = abs(GN.x) >= abs(GN.z) ? GP.z : GP.x;
  float vert = 1.0 - smoothstep(0.35, 0.7, abs(GN.y));
  float sideFace = smoothstep(0.45, 0.7, abs(GN.x));
  float hside = GP.x >= 0.0 ? 1.0 : -1.0;
  vec3 bmin = uBox0.xyz, bmax = uBox1.xyz, size = bmax - bmin;
  float edgeY = textureLod(uHull, vec2((GP.z - bmin.z) / size.z, 0.5), 0.0).g;       // the deck edge's height here
  vec3 hseed = fract(bmax * 0.731 + bmin * 0.419) * 97.0;
  float mott = n1(GP * 0.5 + 1.9, 0.5) * 0.6 + n1(GP * 1.9 + 7.7, 1.9) * 0.4;
  float alb = 0.875 + 0.04 * mott + 0.03 * n1(GP * 11.0, 11.0);
  r = 0.66 + 0.05 * (n1(GP * 2.3 + 4.0, 2.3) - 0.5);

  // Boot topping and anti-fouling red.
  float below = body ? 1.0 - smoothstep(BootLow - 0.03, BootLow + 0.03, y) : 0.0;
  float boot = body ? (1.0 - below) * (1.0 - smoothstep(BootHigh - 0.03, BootHigh + 0.03, y)) : 0.0;
  float above = 1.0 - boot - below;

  // Plates: strakes 2.4 m deep and plates 7 m long, the butts of each strake shifted against the next.
  float su = (y - BootHigh) / 2.4, strake = floor(su);
  float pu = (along + 3.5 * fract(strake * 0.5) * 2.0) / 7.0, plate = floor(pu);
  float dS = near0(su) * 2.4, dB = near0(pu) * 7.0;                  // metres to the nearest seam and butt
  float shell = (wood || !body) ? 0.0 : 1.0 - smoothstep(0.75, 0.93, abs(GN.y));
  if (shell > 0.0) {
    float seam = max(ln(dS, 0.009), ln(dB, 0.007) * step(0.02, abs(dS)));
    alb -= 0.16 * seam * shell;
    vec3 T = abs(GN.x) >= abs(GN.z) ? vec3(0, 0, 1) : vec3(1, 0, 0);
    // The upper strake laps the lower one; the butts are flush with a shallow groove.
    bump += shell * seen(0.035) * 0.55 * vec3(0, 1, 0) * ridge(dS, 0.03);
    bump += shell * seen(0.025) * 0.35 * T * ridge(dB, 0.02);
    if (uFlags.x < 0.5 && px < 0.035) {
      // Rivet heads: a double row at each strake's edge, a row either side of a butt, 9 cm apart.
      float k = seen(0.035) * shell;
      float e = abs(dS) - 0.075; vec2 q = vec2(near0(along / 0.09) * 0.09, e);
      vec2 q2 = vec2(near0(y / 0.09) * 0.09, abs(dB) - 0.07);
      float d1 = length(q), d2 = length(q2), rr = 0.0175;
      if (d1 < rr) { bump += k * (T * q.x + vec3(0, 1, 0) * q.y * sign(dS)) / rr * 0.9; }
      else if (d2 < rr && abs(dS) > 0.12) { bump += k * (vec3(0, 1, 0) * q2.x + T * q2.y * sign(dB)) / rr * 0.9; }
      alb -= 0.05 * k * (smoothstep(0.03, rr, d1) * step(rr, d1) + smoothstep(0.03, rr, d2) * step(rr, d2));
    }
    // The frames show faintly through the plating.
    float fr = size.z > 90.0 ? 1.2 : 0.75;
    bump += T * sin(6.2831853 * near0(along / fr)) * 0.011 * shell * seen(fr * 0.5) * (0.4 + 0.6 * mott);
  } else if (wood) {
    float d = near0(y / 0.16) * 0.16;
    alb -= 0.07 * ln(d, 0.003) * vert;
  }
  col = Paint * alb;

  vec3 bootc = vec3(0.022, 0.022, 0.024) * alb, redc = vec3(0.20, 0.055, 0.035) * alb;
  col = mix(col, bootc, boot);
  col = mix(col, redc, below);
  // On a black hull a full layer of rust or salt would be brighter than the paint: a boat would look brown, not worn.
  float pale = mix(0.1, 1.0, smoothstep(0.004, 0.04, dot(Paint, vec3(0.2126, 0.7152, 0.0722))));
  // A waterline of salt and oil just above the boot topping, and salt dried white in a ragged line.
  float grime = body ? (1.0 - smoothstep(BootHigh, BootHigh + 1.6, y)) * above : 0.0;
  col *= 1.0 - 0.36 * grime * wx;
  float salt = smoothstep(0.45, 0.75, fb(vec3(GP.x * 0.9, GP.y * 4.0, GP.z * 0.9) + 6.2, 4.0)) * (1.0 - smoothstep(BootHigh + 0.2, BootHigh + 1.8, y)) * above;
  if (body) col = mix(col, col * 0.8 + 0.045 * mix(0.05, 1.0, pale), salt * 0.4 * wx);
  // Growth and slime on the bottom, darker and greener towards the waterline.
  float slime = below * smoothstep(0.4, 0.75, fb(vec3(GP.x * 0.6, GP.y * 0.9, GP.z * 0.16) + 12.0, 0.9)) * (0.35 + 0.65 * smoothstep(-4.0, -0.4, y));
  col = mix(col, col * 0.62 + vec3(0.008, 0.012, 0.006), slime * 0.55 * wx);
  // Thin runs of rust down the topsides.
  float topside = above * vert;
  float streak = n1(vec3(GP.x * 7.0, GP.y * 0.5, GP.z * 7.0) + 1.3, 7.0) * n1(vec3(GP.x * 19.0, GP.y * 1.1, GP.z * 19.0) + 4.1, 19.0);
  float run = smoothstep(0.36, 0.62, streak) * topside * 0.72 * smoothstep(0.35, 0.65, n1(GP * 0.25 + 4.4, 0.25)) * wx;
  col = mix(col, col * 0.66 + vec3(0.22, 0.11, 0.06) * 0.2 * pale, run);
  // Uneven paint, and the topsides darker low down.
  float patchy = n1(GP * 0.3 + 3.7, 0.3) * 0.6 + n1(GP * 0.9 + 8.1, 0.9) * 0.4;
  col *= mix(1.0, (0.9 + 0.2 * patchy) * (body ? mix(0.88, 1.0, smoothstep(BootHigh, BootHigh + 5.0, y)) : 1.0), wx);
  r = r * mix(1.0, 0.85 + 0.3 * n1(GP * 0.6 + 2.9, 0.6), wx) + run * 0.1;
  metal = 0.066;
  if (!body) return;

  float bz0 = bmin.z, bz1 = bmax.z, f = sat((GP.z - bz0) / max(bz1 - bz0, 1.0));   // 0 at the stem, 1 at the stern
  float bow = 1.0 - smoothstep(0.02, 0.3, f);
  // The band the sea keeps wet: darker and glossy, higher and ragged at the bow. Dry when the sea is taken away.
  float wetTop = BootHigh + 0.6 + 0.35 * fb(vec3(GP.x * 0.25, 0.0, GP.z * 0.25) + 2.2, 0.25) + 1.6 * bow * smoothstep(40.0, 120.0, size.z);
  float wet = (1.0 - smoothstep(wetTop - 0.9, wetTop, y)) * (1.0 - below) * uSun.w;
  col *= 1.0 - 0.3 * wet;
  r = mix(r, r * mix(0.68, 0.5, pale), wet);                       // a boat, all of whose side is wet, must not gleam like chrome
  r = mix(r, 0.3, below * uSun.w);
  // Salt from the bow spray on the forward third.
  float hgt = 1.0 - smoothstep(BootHigh + 2.0, BootHigh + 8.5, y);
  float film = 0.35 + 0.65 * fb(GP * 0.5 + 1.1, 0.5);
  float drip = smoothstep(0.52, 0.74, fb(vec3(GP.x * 6.0, GP.y * 0.3, GP.z * 6.0) + 9.9, 6.0));
  float spray = sat(bow * hgt * above * (film * 0.45 + drip * 0.55) * (1.0 - 0.7 * wet)) * wx;
  col = mix(col, min(vec3(0.24, 0.25, 0.25) * alb * 1.5, col * 3.0 + 0.045), spray * 0.32 * mix(0.3, 1.0, pale));      // thin on dark paint
  r = mix(r, 0.92, spray * 0.6);
  // Chips and scrapes down to rust: on the convex edges, and where fenders, tugs and the anchor chain rub.
  float close = 1.0 - smoothstep(0.05, 0.22, px);
  if (close * wx > 0.0) {
    float edge = smoothstep(1.5, 6.0, vAo.z) * (1.0 - smoothstep(36.0, 84.0, vAo.z)) * vAo.y;
    float zone = (1.0 - smoothstep(BootHigh + 0.3, BootHigh + 1.6, y)) * smoothstep(0.62, 0.8, fb(vec3(GP.x * 0.4, GP.y * 1.2, GP.z * 0.18) + 3.3, 1.2));
    zone = max(zone, (1.0 - smoothstep(0.0, 0.05, f)) * 0.5 * pale);
    float nz = fb(GP * 9.0 + 0.7, 9.0);
    float wv = (edge * 0.30 + zone * 0.20) * above * close * wx;
    float bare = smoothstep(0.0, 0.04, wv + nz - 1.0);
    float rim = smoothstep(0.0, 0.04, wv * 1.15 + nz - 1.0) - bare;
    float rusted = smoothstep(0.42, 0.6, n1(GP * 14.0 + 7.3, 14.0));
    vec3 rustc = vec3(0.13, 0.06, 0.03);
    col = mix(col, col * 0.7 + rustc * 0.3, rim);
    col = mix(col, mix(vec3(0.16, 0.155, 0.15), rustc, rusted), bare);
    r = mix(mix(r, mix(0.42, 0.88, rusted), bare), 0.8, rim);
    metal = mix(metal, (1.0 - rusted) * 0.85, bare);
  }
  // Plates a shade apart in tone and sheen. A fifth of it stays on clean paint.
  float hage = 0.65 + 0.35 * hash(hseed + 2.2);
  float hv = above * vert, hg = hage * hv * wx;
  if (!wood) {
    vec3 cell = vec3(plate, strake, hside) + hseed;
    float k = hage * hv * mix(0.2, 1.0, wx);
    col *= 1.0 + 0.16 * (hash(cell) - 0.5) * k;
    r *= 1.0 + 0.2 * (hash(cell + 9.1) - 0.5) * k;
  }
  // Stains run down from the scuppers along the deck edge.
  float scol = floor(along / 4.5);
  vec3 sc = vec3(scol, hside, 0.0) + hseed;
  float sh1 = hash(sc), sh2 = hash(sc + 1.7), sh3 = hash(sc + 3.3), sh4 = hash(sc + 5.9), sh5 = hash(sc + 7.1);
  float scale = clamp(size.z / 110.0, 0.3, 1.0);                    // small craft have low sides
  float ytop = edgeY > 1.0 ? edgeY - 0.25 - 0.2 * sh3 : BootHigh + (2.5 + 9.0 * sh3) * scale;
  float slen = max(ytop - BootHigh, 0.5) * (0.30 + 0.70 * sh4 * sh4);
  float sdown = sat((ytop - y) / max(slen, 0.1));
  float swide = (0.20 + 0.34 * sh2 * sh2) * (0.6 + 0.9 * sdown) * mix(scale, 1.0, 0.4);
  float swob = 0.03 * sin(y * 0.9 + sh1 * 6.28);                    // water runs straight: a wobble reads as a crack
  float stain = (1.0 - smoothstep(0.0, swide, abs(along - (scol + 0.25 + 0.5 * sh1) * 4.5 + swob)))
    * (1.0 - smoothstep(ytop - 0.12, ytop + 0.05, y)) * (1.0 - smoothstep(0.55, 1.0, sdown)) * (1.0 - 0.55 * sdown) * step(sh5, 0.7)
    * (0.35 + 0.65 * n1(vec3(along * 11.0, y * 0.5, hside) + hseed, 11.0)) * sideFace;
  vec3 stainc = mix(col * 0.68, col * 0.45 + vec3(0.075, 0.036, 0.016) * (wood ? 0.2 : pale), hash(sc + 11.3));
  col = mix(col, stainc, sat(stain * hg));
  r = mix(r, r * 0.9 + 0.08, stain * hg);
  // Rust under the hawse pipes, from the anchor and its chain.
  float hlen = max(bz1 - bz0, 10.0), hy = uHawse.y;
  float hdown = (hy - y) / max(hy - BootHigh, 0.5), hw = clamp(0.004 * hlen, 0.12, 0.9) * (1.0 + 0.8 * sat(hdown));
  hw *= mix(0.45, 1.0, smoothstep(0.0, 0.3, hdown)) * (0.75 + 0.5 * n1(vec3(GP.z * 2.0, y * 1.1, 3.0), 2.0));
  float hawse = uHawse.z * (1.0 - smoothstep(hw * 0.4, hw, abs(GP.z - uHawse.x + 0.15 * sin(y * 2.3)))) * smoothstep(-0.02, 0.10, hdown) * (1.0 - smoothstep(0.85, 1.05, hdown))
    * (1.0 - 0.5 * sat(hdown)) * sideFace * (0.35 + 0.65 * n1(vec3(GP.z * 9.0, y * 0.4, 5.0), 9.0));
  col = mix(col, col * 0.5 + vec3(0.080, 0.038, 0.017) * pale, hawse * 0.85 * above * wx);
  r = mix(r, 0.85, hawse * 0.5 * above * wx);
  // Rust weeping along the top of the boot topping.
  if (!wood) {
    float wl = (1.0 - smoothstep(BootHigh + 0.15, BootHigh + 1.1, y)) * smoothstep(BootHigh - 0.5, BootHigh, y);
    float wlr = smoothstep(0.52, 0.7, fb(vec3(along * 0.22, y * 0.8, hside * 3.0) + hseed, 0.8));
    float wd = smoothstep(0.55, 0.8, n1(vec3(along * 3.0, y * 0.35, hside) + hseed + 4.0, 3.0));
    float wm = wlr * mix(0.55, 1.0, wd) * (1.0 - smoothstep(BootHigh + 0.5, BootHigh + 1.1, y) * (1.0 - wd));
    col = mix(col, col * 0.62 + vec3(0.06, 0.032, 0.018) * pale, wl * wm * 0.6 * hage * sideFace * (1.0 - below) * wx);
  }
}
`;

// Every other surface, M_PF_Surface. vM0.w: the kind; vM1..3: the finish of that kind (KINDS and FINISH in pf_materials.py).
GLSL.surfPaint = `
const float K_PAINT = 1.0, K_AIR = 2.0, K_METAL = 3.0, K_PLY = 4.0, K_CLOTH = 5.0, K_SKIN = 6.0, K_WOOD = 7.0, K_PLANKS = 8.0, K_RUBBER = 9.0, K_LINO = 11.0;
bool isK(float k) { return abs(vM0.w - k) < 0.5; }
void paint(vec3 P0, vec3 GN, inout vec3 col, inout float rough, inout float metal, inout float spec, inout vec3 bump) {
  vec3 Paint = col, RustColor = vec3(0.0843, 0.0242, 0.0085), PrimerColor = vec3(0.0595, 0.0331, 0.0242);
  if (!isK(K_PAINT)) PrimerColor = vec3(0.1879, 0.0363, 0.0174);
  float wx = uSunCol.w, px = gPx;
  // A part that stands on the ship several times (a gun mount) is worn its own way each time.
  vec3 GP = P0 + vSeed.xyz;
  bool big = vSeed.w > 0.5;
  vec3 a = pow(abs(GN), vec3(4.0)), Wt = a / dot(a, vec3(1.0));
  vec3 occl = vec3(vAo.x);
  float Wear = vM1.w * wx, wearC = vM2.x, wk = sat(vM1.w * 2.0) * wx;
  float alb = 0.9, up = smoothstep(0.8, 0.95, GN.y), dirt = n1(GP * 3.1 + 2.0, 3.1);
  float vert = 1.0 - smoothstep(0.35, 0.7, abs(GN.y));
  rough = vM1.x; metal = vM1.y; spec = isK(K_PAINT) ? 0.32 : 0.5;
  if (isK(K_PAINT)) rough += 0.08 * up;                          // non-skid deck paint is dead flat
  alb += 0.04 * (n1(GP * 1.7 + 9.0, 1.7) - 0.5) + 0.03 * (n1(GP * 9.0, 9.0) - 0.5);
  float dk = isK(K_PLANKS) ? 2.0 : isK(K_LINO) ? 3.0 : (isK(K_PAINT) ? 1.0 : 0.0);

  if (isK(K_AIR)) {
    // Stressed-skin panels: rows with long panels in them, butts staggered, flush rivets along the seams.
    vec2 uv = Wt.x > 0.5 ? P0.zy : Wt.y > 0.5 ? P0.xz : P0.xy;
    vec3 U = Wt.x > 0.5 ? vec3(0, 0, 1) : vec3(1, 0, 0), W = Wt.x > 0.5 || Wt.y <= 0.5 ? vec3(0, 1, 0) : vec3(0, 0, 1);
    float ru = uv.y / 0.95 + 0.5, row = floor(ru), pu = uv.x / 1.45 + hash(vec3(row, 3.0, 1.0)), pan = floor(pu);
    float dr = near0(ru) * 0.95, dp = near0(pu) * 1.45, sharp = smoothstep(0.55, 0.8, max(Wt.x, max(Wt.y, Wt.z)));
    float seam = max(ln(dr, 0.0022), ln(dp, 0.0022));
    alb = 0.935 + (hash(vec3(pan, row, 5.0)) - 0.5) * 0.05 * mix(0.35, 1.0, wx) - seam * 0.30 * sharp + 0.03 * (n1(GP * 1.3, 1.3) - 0.5);
    bump += sharp * seen(0.008) * 0.30 * (W * ridge(dr, 0.006) + U * ridge(dp, 0.006));
    if (px < 0.006) {
      vec2 q1 = vec2(near0(uv.x / 0.025) * 0.025, abs(dr) - 0.016), q2 = vec2(near0(uv.y / 0.025) * 0.025, abs(dp) - 0.016);
      float d = min(length(q1), length(q2));
      alb -= 0.10 * sharp * seen(0.006) * ln(d - 0.0034, 0.0008);
    }
    // The skin's soft waviness between its frames, seen in the sheen.
    bump += sharp * U * sin(6.2831853 * uv.x / 0.48) * 0.006 * seen(0.25);
    // Fading by the sun and the salt, stronger where the skin looks up.
    col = Paint * alb;
    float fade = (0.5 + 0.5 * fb(GP * 0.9 + 6.0, 0.9)) * (0.35 + 0.65 * sat(GN.y)) * wx;
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, mix(col, vec3(lum), 0.30) * 1.08 + 0.003, fade * 0.5);
  } else if (isK(K_PAINT) && big) {
    // Bulkhead and deck plating: seams as faint grooves.
    vec2 uv = Wt.y > 0.5 ? P0.zx : Wt.x > 0.5 ? P0.zy : P0.xy;
    vec3 U = Wt.z > 0.5 ? vec3(1, 0, 0) : vec3(0, 0, 1), W = Wt.y > 0.5 ? vec3(1, 0, 0) : vec3(0, 1, 0);
    vec2 sz = Wt.y > 0.5 ? vec2(6.0, 1.8) : vec2(4.6, 2.3);
    float ru = uv.y / sz.y + 0.18, row = floor(ru), pu = uv.x / sz.x + 0.5 * fract(row * 0.5) * 2.0, pan = floor(pu);
    float dr = near0(ru) * sz.y, dp = near0(pu) * sz.x, sharp = smoothstep(0.7, 0.9, max(Wt.x, max(Wt.y, Wt.z)));
    // Tubes and rails are not plated: only faces that are nearly flat take a seam.
    sharp *= 1.0 - smoothstep(0.4, 1.4, vAo.z);
    float seam = max(ln(dr, 0.006), ln(dp, 0.006));
    alb += sharp * ((hash(vec3(pan, row, 8.0)) - 0.5) * 0.06 * mix(0.4, 1.0, wx) - 0.10 * seam);
    bump += sharp * seen(0.02) * 0.35 * (W * ridge(dr, 0.016) + U * ridge(dp, 0.016));
    col = Paint * alb;
  } else if (isK(K_PLANKS)) {
    if (GN.y > 0.6) {
      // Planks 15 cm wide, some metres between butts, the caulked seams dark. Fore and aft, or athwart on US flight decks.
      vec2 uv = uFlags.y > 0.5 ? P0.zx : P0.xz;
      vec3 X = uFlags.y > 0.5 ? vec3(0, 0, 1) : vec3(1, 0, 0), Z = uFlags.y > 0.5 ? vec3(1, 0, 0) : vec3(0, 0, 1);
      float pw = 0.15, pu = uv.x / pw, pl = floor(pu + 0.5), bu = uv.y / 6.4 + hash(vec3(pl, 1.0, 4.0)), bt = floor(bu);
      float dx = (pu - pl) , ds = (0.5 - abs(dx)) * pw, db = near0(bu) * 6.4;
      float tone = hash(vec3(pl, bt, 2.0)) - 0.5;
      float grain = n1(vec3(uv.x * 60.0, uv.y * 2.0, pl), 60.0) - 0.5;
      float vis = 1.0 - smoothstep(0.06, 0.5, px / pw);
      alb = 0.86 + tone * 0.20 * vis + grain * 0.16 - 0.55 * max(ln(ds, 0.0045), ln(db, 0.004));
      bump += (X * sign(dx) * -0.35 * (1.0 - smoothstep(0.0, 0.012, ds)) + Z * ridge(db, 0.008) * 0.3) * seen(0.02);
      rough += 0.05 * grain;
    }
    col = Paint * alb;
  } else if (isK(K_LINO)) {
    // Linoleum laid in strips across the deck, held down by brass strips.
    // The rest of it stands with the decks below, as in the game.
    col = Paint * alb * (0.95 + 0.1 * n1(GP * 0.8 + 3.0, 0.8));
  } else if (isK(K_METAL)) {
    col = Paint * (alb + 0.05 * (n1(GP * vec3(40.0, 8.0, 40.0), 40.0) - 0.5));
    rough += 0.12 * (n1(GP * 5.0 + 1.0, 5.0) - 0.5);
  } else if (isK(K_CLOTH)) {
    vec2 uv = (Wt.y > 0.5 ? P0.xz : Wt.x > 0.5 ? P0.zy : P0.xy) / 0.0022;
    float weave = px < 0.003 ? (sin(uv.x * PI) * sin(uv.y * PI)) * seen(0.0022) : 0.0;
    col = Paint * (0.92 + 0.05 * weave + 0.07 * (n1(GP * 2.6, 2.6) - 0.5));
    bump += (n4(GP * 5.0, 5.0).yzw - 0.5) * 0.22 * seen(0.2);
    spec = 0.3;
  } else if (isK(K_WOOD) || isK(K_PLY)) {
    float g = n1(vec3(P0.x * 45.0, P0.y * 45.0, P0.z * 1.6), 45.0) - 0.5, g2 = n1(vec3(P0.x * 9.0, P0.y * 9.0, P0.z * 0.5) + 4.0, 9.0) - 0.5;
    col = Paint * (alb + 0.16 * g + 0.10 * g2);
    rough += 0.06 * g;
  } else {
    col = Paint * alb;
    if (isK(K_SKIN)) spec = 0.35;
  }
  // The paint's own skin is never quite flat.
  if (px < 0.05) bump += (n4(GP * 7.0 + 0.5, 7.0).xyz - 0.5) * 0.020 * seen(0.14);

  // Paint rubbed off the convex edges, down to primer, bare metal and rust. The curvature is kept at the corners, and on a
  // small box every corner is an edge: how fast the normal turns here tells the rounded edge from the flat face between.
  float k = vAo.z, turn = length(fwidth(vLN)) / max(px, 1e-4);
  float edge = smoothstep(wearC * 0.25, wearC, k) * (1.0 - smoothstep(0.06, 0.25, px)) * (1.0 - smoothstep(wearC * 6.0, wearC * 14.0, k))
    * smoothstep(0.35, 0.8, occl.g) * vAo.y * smoothstep(0.4 * wearC, 1.2 * wearC, turn);
  if (edge * Wear > 0.0) {
    float nz = n1(GP * 14.0, 14.0) * 0.6 + n1(GP * 45.0, 45.0) * 0.4;
    float w = edge * Wear * 0.78, bare = smoothstep(0.0, 0.04, w + nz - 1.0);
    float prim = vM2.y > 0.0 ? smoothstep(0.0, 0.04, w * (1.0 + 0.15 * vM2.y) + nz - 1.0) : bare;
    col *= 1.0 + vM3.w * edge * Wear;
    rough *= 1.0 - 0.3 * edge * Wear;
    col = mix(col, PrimerColor, prim - bare);
    rough = mix(rough, 0.8, prim - bare);
    metal = mix(metal, 0.0, prim - bare);
    float rusted = smoothstep(1.0 - vM2.w - 0.08, 1.0 - vM2.w + 0.08, n1(GP * 14.0 + 7.3, 14.0));
    col = mix(col, mix(vM3.rgb, RustColor, rusted), bare);
    rough = mix(rough, mix(vM2.z, 0.85, rusted), bare);
    metal = mix(metal, (1.0 - rusted) * vM1.z, bare);
  }
  if (wk > 0.0 && !isK(K_AIR)) {
    // Rust and grime run down the upright faces; the paint is touched up and faded in patches.
    float streak = n1(vec3(GP.x * 3.2, GP.y * 0.3, GP.z * 3.2) + 3.1, 3.2) * n1(vec3(GP.x * 7.5, GP.y * 0.7, GP.z * 7.5) + 8.7, 7.5);
    float run = smoothstep(0.22, 0.5, streak) * vert * wk * 0.8;
    float sel = smoothstep(0.35, 0.7, n1(GP * 0.8 + 14.0, 0.8));      // not everywhere at once
    run *= 0.25 + 0.75 * sel;
    float pale = mix(0.12, 1.0, smoothstep(0.004, 0.04, dot(Paint, vec3(0.2126, 0.7152, 0.0722))));      // as on the hull: black stays black
    col = mix(col, col * 0.6 + RustColor * 0.24 * pale, run);
    float patchy = n1(GP * 0.35 + 5.1, 0.35) * 0.65 + n1(GP * 1.1 + 2.3, 1.1) * 0.35;
    col *= mix(1.0, 0.84 + 0.32 * patchy, wk);
    col *= mix(1.0, mix(0.74, 1.0, smoothstep(0.25, 0.75, occl.g)), wk * vert);
    rough = rough * mix(1.0, 0.85 + 0.3 * n1(GP * 0.7 + 1.7, 0.7), wk) + run * 0.1;
  }
  // Decks: every layer a metre or more across.
  float dw = up * step(0.5, dk);
  if (dw > 0.0 && (big || dk > 1.5)) {
    float wood = abs(dk - 2.0) < 0.5 ? 1.0 : 0.0, lino = dk > 2.5 ? 1.0 : 0.0, steel = dk < 1.5 ? 1.0 : 0.0;
    float cav = 1.0 - smoothstep(0.3, 0.85, occl.g);
    col *= mix(1.0, 0.86 + 0.28 * fb(GP * 0.22 + 11.0, 0.22), dw * wx);
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float warm = sat((Paint.r - Paint.b) / max(Paint.r, 1e-3) * 2.0);
    // Teak bleached by the sun and salt to a silver grey where it lies open, streaked along the planks.
    col = mix(col, lum * vec3(1.08, 1.0, 0.9), 0.65 * warm * wood * dw * wx);
    float open = smoothstep(0.5, 0.9, occl.g) * smoothstep(0.35, 0.7, fb(GP * 0.5 + 3.0, 0.5));
    col = mix(col, lum * vec3(1.04, 1.03, 1.0) * 1.12, 0.5 * open * wood * dw * wx * mix(0.35, 1.0, warm));
    vec2 al = uFlags.y > 0.5 ? P0.zx : P0.xz;
    float grain = n1(vec3(al.x * 4.0, 0.0, al.y * 0.35) + 17.0, 4.0) * n1(vec3(al.x * 1.3, 0.0, al.y * 0.15) + 5.0, 1.3);
    col *= 1.0 - 0.22 * smoothstep(0.15, 0.45, grain) * wood * dw * wx;
    // Grime and oil in the corners and under fittings.
    col = mix(col, col * 0.45 + vec3(0.012, 0.010, 0.008), 0.6 * cav * dw * wx);
    rough = mix(rough, 0.92, 0.5 * cav * dw * wx);
    // Steel: rust bleeding from the corners and in patches; walkways polished and scuffed lighter.
    float rs = smoothstep(0.68, 0.85, fb(GP * 1.1 + 4.0, 1.1) + 0.12 * cav) * steel * wx;
    col = mix(col, col * 0.55 + RustColor * 0.22, 0.6 * rs * dw);
    rough = mix(rough, 0.9, rs * dw);
    float walk = smoothstep(0.55, 0.72, n1(vec3(GP.x * 0.9, 0.0, GP.z * 0.12) + 9.0, 0.9)) * (1.0 - cav) * steel * wx;
    col *= 1.0 + 0.1 * walk * dw;
    rough *= 1.0 - 0.12 * walk * dw;
    // Linoleum: sheets six feet wide laid across the ship, every seam under a brass strip an inch wide with a screw each
    // three inches. It fades to a dull tan, feet wear paler lanes fore and aft, dirt lies along the strips.
    if (lino > 0.5) {
      float sz = (P0.z - 1.18 + 0.008 * sin(P0.x * 1.3)) / 1.82, sheet = floor(sz + 0.5), sd = abs(sz - sheet) * 1.82;
      float tone = hash(vec3(floor(sz), 3.0, 7.0));
      col *= 1.0 + (0.14 * tone - 0.07) * mix(0.4, 1.0, wx);
      float faded = smoothstep(0.5, 0.9, occl.g) * (0.35 + 0.65 * smoothstep(0.35, 0.7, fb(GP * 0.45 + 3.0, 0.45))) * wx;
      lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, lum * vec3(1.30, 1.0, 0.76) * 1.22, 0.5 * faded * up);
      float lane = smoothstep(0.45, 0.75, n1(vec3(GP.x * 0.8, 0.0, GP.z * 0.07) + 9.0, 0.8)) * (1.0 - cav) * wx;
      col *= 1.0 + 0.13 * lane * up;
      rough *= 1.0 + 0.12 * lane * up - 0.12 * tone;
      float scuff = smoothstep(0.15, 0.6, n1(vec3(GP.x * 13.0, 0.0, GP.z * 0.9) + 2.0, 13.0) * fb(vec3(GP.x * 1.7, 0.0, GP.z * 1.1) + 6.0, 1.7)) * wx;
      col *= 1.0 + (0.10 * lane - 0.13) * scuff * up;
      col = mix(col, col * 0.62, smoothstep(0.66, 0.8, fb(GP * 0.8 + 27.0, 0.8)) * up * wx);
      // Where the model carries the strips itself none are drawn.
      float drawn = up * (1.0 - uFlags.z);
      col *= 1.0 - 0.28 * (1.0 - smoothstep(0.0, 0.11, sd)) * drawn * mix(0.4, 1.0, wx);
      float strip = ln(sd, 0.014) * drawn, polish = n1(vec3(GP.x * 1.6, sheet, 5.0), 1.6) * (0.6 + 0.4 * lane);
      float screw = (1.0 - smoothstep(0.004, 0.0065, length(vec2(near0(GP.x / 0.076) * 0.076, sd)))) * (1.0 - smoothstep(0.004, 0.012, px));
      col = mix(col, vec3(0.319, 0.214, 0.078) * (0.62 + 0.5 * polish) * (1.0 - 0.45 * screw), strip);
      rough = mix(rough, 0.42 + 0.25 * (1.0 - polish), strip);
      metal = mix(metal, 0.55 * polish, strip);
    }
    // Standing water, more where the deck meets a coaming.
    float wet = smoothstep(0.7, 0.86, fb(GP * 0.5 + 21.0, 0.5) + 0.35 * cav) * dw * wx * uSun.w * mix(0.75, 0.15, wood);
    col *= 1.0 - 0.18 * wet;
    rough = mix(rough, 0.24, 0.7 * wet);
    bump *= 1.0 - 0.7 * wet;
  }
}
`;

GLSL.glassMain = `
void main() {
  vec3 V = uEye.xyz - vP;
  float dist = length(V); V /= dist;
  gPx = dist * uEye.w;
  vec3 N = normalize(vN);
  if (dot(N, V) < 0.0) N = -N;
  float nv = max(dot(N, V), 0.02), F = 0.045 + 0.955 * pow(1.0 - nv, 5.0);
  float air = uTime.z, a = mix(0.82, 0.26, air);
  vec3 c = vM0.rgb * (irradiance(N) + uSunCol.rgb * max(dot(N, uSun.xyz), 0.0) * 0.6) * a * mix(1.0, 0.5, air);
  c += textureLod(uEnv, reflect(-V, N), 0.4).rgb * F * mix(0.35, 1.0, vAo.x);
  vec3 H = normalize(uSun.xyz + V);
  float sh = dot(N, uSun.xyz) > 0.0 ? sunlight(vP, N) : 0.0;
  c += uSunCol.rgb * F * min(dGGX(sat(dot(N, H)), 0.012), 60.0) * sh * 0.4;
  oCol = vec4(c, 1.0 - (1.0 - a) * (1.0 - F));
}
`;

// Depth from the sun, and the point under the pointer.
GLSL.depthVS = `
layout(location=0) in vec3 aPos;
layout(location=4) in vec4 iX; layout(location=5) in vec4 iY; layout(location=6) in vec4 iZ;
uniform vec3 uLo; uniform vec3 uSize; uniform mat4 uM; out float vD; out float vY;
void main() { vec4 h = vec4(uLo + aPos * uSize, 1.0), w = vec4(dot(iX, h), dot(iY, h), dot(iZ, h), 1.0); gl_Position = uM * w; vD = gl_Position.w; vY = w.y; }
`;
GLSL.depthFS = `void main() {}`;
GLSL.pickFS = `in float vD; in float vY; uniform float uDry; layout(location=0) out vec4 o;
void main() { if (uDry > 0.5 && vY < 0.0) discard; float d = clamp(vD / 4000.0, 0.0, 0.999999); vec3 e = fract(d * vec3(1.0, 255.0, 65025.0)); e -= e.yzz * vec3(1.0 / 255.0, 1.0 / 255.0, 0.0); o = vec4(e, 1.0); }`;

// --- Sky -------------------------------------------------------------------------------------------------------------
// One scattering of sunlight in clear air with a little haze, and thin high cloud. skyOf in viewer.js is the same sum.
GLSL.sky = `
const vec3 BR = vec3(0.0487, 0.1134, 0.2780), OZ = vec3(0.012, 0.046, 0.001); const float BM = 0.030;   // air, ozone, haze
vec3 skyClear(vec3 d, vec3 s) {
  float h = max(d.y, 0.0), mu = dot(d, s);
  float X = 1.0 / (h + 0.09 * exp(-h * 9.0) + 0.012), Xs = 1.0 / (max(s.y, 0.0) + 0.06);
  vec3 b = BR + BM, T = exp(-b * X), Ts = exp(-(b + OZ) * Xs * 0.75);
  float pr = 0.0597 * (1.0 + mu * mu), g = 0.76, pm = 0.0796 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
  vec3 one = (BR * pr + BM * pm) / b * Ts, many = vec3(0.030, 0.034, 0.044) * mix(vec3(1.0), Ts, 0.6) * smoothstep(-0.12, 0.35, s.y);
  return (one * 15.0 + many * 7.0) * (1.0 - T);
}
`;
GLSL.clouds = `
vec3 sky(vec3 d, vec3 s, float lod) {
  vec3 c = skyClear(d, s);
  if (d.y > 0.0) {
    vec3 q = vec3(d.xz / (d.y + 0.12) * 1.1, 0.37);
    float a = 0.0, w = 0.5; vec3 p = vec3(q.x * 1.0, q.y * 2.1, q.z);
    for (int i = 0; i < 5; i++) { vec3 k = floor(p), f = p - k; f = f * f * (3.0 - 2.0 * f); a += w * textureLod(uNoise, (k + f + 0.5) / 64.0, lod).g; p = p * 2.07 + 3.1; w *= 0.5; }
    float m = smoothstep(0.47, 0.80, a) * smoothstep(0.015, 0.20, d.y) * 0.7;
    vec3 cl = mix(uSunCol.rgb, dot(uSunCol.rgb, vec3(0.3, 0.5, 0.2)) * vec3(0.98, 1.0, 1.04), 0.8) * (0.26 + 0.30 * pow(max(dot(d, s), 0.0), 10.0)) + skyClear(vec3(0.0, 1.0, 0.0), s) * 0.9;
    c = mix(c, cl, m);
  }
  return c;
}
`;
GLSL.fullVS = `void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.99999, 1.0); }`;
GLSL.envFS = `
uniform sampler3D uNoise; uniform vec3 uFx; uniform vec3 uFy; uniform vec3 uFz; uniform float uFace; uniform vec3 uGround; layout(location=0) out vec4 o;
${GLSL.sky}${GLSL.clouds}
void main() {
  vec2 p = gl_FragCoord.xy / uFace * 2.0 - 1.0;
  vec3 d = normalize(uFx * p.x + uFy * p.y + uFz);
  vec3 c = sky(vec3(d.x, max(d.y, 0.0), d.z), uSun.xyz, 1.0);
  if (d.y < 0.0) {
    // The sea throws back the sky at a low angle and its own colour looked into.
    float F = uSun.w > 0.5 ? 0.02 + 0.98 * pow(1.0 - min(-d.y * 1.4, 1.0), 5.0) : 0.0;
    c = mix(uGround, skyClear(vec3(d.x, -d.y, d.z), uSun.xyz), F * 0.8);
  }
  o = vec4(c, 1.0);
}`;
GLSL.skyFS = `
uniform sampler3D uNoise; uniform mat4 uInv; uniform vec3 uGround; layout(location=0) out vec4 o;
${GLSL.sky}${GLSL.clouds}
void main() {
  vec2 p = gl_FragCoord.xy / uView.xy * 2.0 - 1.0;
  vec4 h = uInv * vec4(p, 1.0, 1.0);
  vec3 d = normalize(h.xyz / h.w - uEye.xyz);
  vec3 c = sky(vec3(d.x, max(d.y, 0.0), d.z), uSun.xyz, 0.0);
  float m = dot(d, uSun.xyz);
  c += uSunCol.rgb * (smoothstep(0.99995, 0.99998, m) * 40.0 + 0.05 * exp((m - 1.0) * 700.0) + 0.02 * exp((m - 1.0) * 60.0));
  vec3 hz = skyClear(vec3(d.x, 0.0, d.z), uSun.xyz);
  if (d.y < 0.0) c = mix(hz, uSun.w > 0.5 ? uBody.rgb : uGround, 1.0 - exp(d.y * (uSun.w > 0.5 ? 70.0 : 14.0)));   // under the sea its own colour at once, as the hull below fades into it
  o = vec4(c, 1.0);
}`;

// --- The sea ----------------------------------------------------------------------------------------------------------
GLSL.seaVS = `
layout(location=0) in vec2 aRing; uniform vec4 uMid; out vec3 vP; out float vR;
void main() {
  // Rings round the point looked at, closer together near it; the waves die out where the rings are too far apart for them.
  vec2 p = uMid.xy + aRing * uMid.z;
  vR = length(aRing) * uMid.z;
  float fade = 1.0 - smoothstep(uMid.z * 60.0, uMid.z * 220.0, vR);
  vP = vec3(p.x, waveH(p) * fade, p.y);
  gl_Position = uVP * vec4(vP, 1.0);
}`;
GLSL.seaFS = `
in vec3 vP; in float vR; layout(location=0) out vec4 o;
uniform sampler2D uSlope; uniform sampler2D uHull; uniform sampler2D uRefl;
${GLSL.sky}
float hullHalf(float z) { float t = (z - uBox0.z) / (uBox1.z - uBox0.z); return t < 0.0 || t > 1.0 ? -1.0 : texture(uHull, vec2(t, 0.5)).r; }
void main() {
  float hb = hullHalf(vP.z), gap = 1e3;
  // No water inside an open boat: the sea stops at the shell.
  if (hb > 0.0) { gap = abs(vP.x) - hb; if (gap < -0.12) discard; }
  vec3 V = uEye.xyz - vP; float dist = length(V); V /= dist;
  float px = dist * uEye.w / max(V.y, 0.05), pxs = dist * uEye.w;
  vec2 sl = vec2(0.0); float lost = 0.0, t = uTime.x, amp = uTime.y;
  for (int i = 0; i < 7; i++) {
    float k = length(uWave[i].xy), vis = 1.0 - smoothstep(0.5, 2.5, px * k);
    vec2 g = uWave[i].xy * uWave[i].w * cos(dot(uWave[i].xy, vP.xz) - uWave[i].z * t + float(i) * 1.7) * amp;
    sl += g * vis; lost += (1.0 - vis) * dot(uWave[i].xy, uWave[i].xy) * uWave[i].w * uWave[i].w * 0.5 * amp * amp;
  }
  // Wind ripples on three sizes, from one tile.
  float calm = mix(0.55, 1.0, sat(amp));
  vec2 w1 = vec2(0.45, 0.8) * t, w2 = vec2(-0.6, 0.35) * t;
  vec2 a = texture(uSlope, (vP.xz + w1 * 1.6) / 31.0).rg * 2.0 - 1.0, b = texture(uSlope, (vP.zx + w2) / 9.7).rg * 2.0 - 1.0, c = texture(uSlope, (vP.xz * 0.98 - w1 * 0.5) / 2.9).rg * 2.0 - 1.0;
  float va = 1.0 - smoothstep(0.3, 5.0, px), vb = 1.0 - smoothstep(0.1, 1.8, px), vc = 1.0 - smoothstep(0.03, 0.6, px);
  sl += (a * 0.16 + b.yx * 0.17 + c * 0.13) * calm;
  vec2 sr = sl - (c * 0.13 * smoothstep(0.004, 0.03, px) + b.yx * 0.17 * smoothstep(0.03, 0.2, px)) * calm;
  lost += (0.0016 * (1.0 - va) + 0.0018 * (1.0 - vb) + 0.0011 * (1.0 - vc)) * calm * calm + 0.0009;
  vec3 N = normalize(vec3(-sl.x, 1.0, -sl.y));
  float nv = max(dot(N, V), 0.0);
  if (nv < 0.03) { N = normalize(N + V * (0.03 - nv)); nv = 0.03; }
  float rough = clamp(sqrt(sqrt(lost * 2.0)), 0.05, 0.6);
  float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0) / (1.0 + 3.0 * rough);
  vec3 R = reflect(-V, N); R.y = abs(R.y) + 0.01;
  vec3 refl = textureLod(uEnv, normalize(R), rough * 4.0).rgb;
  if (uView.w > 0.5) {
    vec2 uv = gl_FragCoord.xy / uView.xy;
    vec2 off = vec2(dot(sr, normalize(vec2(V.z, -V.x) + 1e-5)), dot(sr, normalize(V.xz + 1e-5)));
    // A ripple shifts the image by twice its slope times the way to the thing mirrored.
    float k = min(2.0 * (min(max(gap, 0.0), 25.0) + 1.0) / (dist * uEye.w * uView.y), 0.35);
    float bl = log2(1.0 + 0.12 * k * uView.y * 0.5);                  // the small ripples blur what they do not shift
    vec4 s = textureLod(uRefl, uv + vec2(off.x * 0.5, -abs(off.y)) * k, bl) * 0.6 + textureLod(uRefl, uv + vec2(off.x * 0.8, -abs(off.y) * 1.8) * k, bl + 1.0) * 0.4;
    s.rgb /= max(s.a, 0.01);
    refl = mix(refl, s.rgb, s.a);
  }
  float sh = sunlight(vP, vec3(0.0, 1.0, 0.0));
  vec3 H = normalize(uSun.xyz + V);
  float al = max(rough * rough, 0.003), nl = max(dot(N, uSun.xyz), 0.0);
  float Fs = 0.02 + 0.98 * pow(1.0 - sat(dot(V, H)), 5.0);
  vec3 glint = uSunCol.rgb * nl * sh * PI * Fs * min(dGGX(sat(dot(N, H)), al) * vSmith(nv, max(nl, 0.02), al), 14.0);
  vec3 c0 = refl * F + min(glint, vec3(9.0));
  float under = F;
  // The light that comes up out of the water is weaker in the ship's shadow, and stronger through a crest against the sun.
  float crest = sat(vP.y / max(amp * 0.6, 0.05)) * 0.5;
  c0 += uBody.rgb * (1.0 - F) * ((sh - 1.0) * 0.42 + crest * 0.35);
  // Foam where the sea laps at the shell.
  if (gap < 2.2) {
    float n = texture(uSlope, vP.xz / 4.6 + t * vec2(0.012, 0.009)).b, n2 = texture(uSlope, vP.zx / 13.0 - t * 0.006).b, n3 = texture(uSlope, vP.xz / 0.83 - t * vec2(0.03, 0.02)).b;
    n += (n3 - 0.5) * 0.9 * (1.0 - smoothstep(0.02, 0.3, px));
    float f = smoothstep(0.50, 0.86, n * 0.6 + n2 * 0.4 + 0.14 * exp(-max(gap, 0.0) * 2.2) - 0.10 * max(gap, 0.0)) * (1.0 - smoothstep(0.3, 2.0, gap)) * 0.40;
    vec3 fc = vec3(0.72, 0.76, 0.78) * (uSunCol.rgb * max(uSun.y, 0.0) * sh * 0.9 + irradiance(vec3(0, 1, 0)));
    c0 = mix(c0, fc, f); under = mix(under, 1.0, f);
  }
  // Haze takes the far sea into the horizon.
  float hz = 1.0 - exp(-dist / uTime.w);
  vec3 hc = skyClear(normalize(vec3(-V.x, 0.0, -V.z)), uSun.xyz);
  c0 = mix(c0, hc, hz); under = mix(under, 1.0, hz);
  o = vec4(c0, under);
}`;

// --- The floor under a ship out of the water, or under an aircraft ------------------------------------------------------
GLSL.floorVS = `layout(location=0) in vec2 aRing; uniform vec4 uMid; out vec3 vP;
void main() { vec2 p = uMid.xy + aRing * uMid.z; vP = vec3(p.x, uMid.w, p.y); gl_Position = uVP * vec4(vP, 1.0); }`;
GLSL.floorFS = `
in vec3 vP; layout(location=0) out vec4 o;
${GLSL.sky}
float gPx2;
float fl(float d, float w) { float a = max(gPx2, 1e-4); return clamp((w - abs(d)) / a + 0.5, 0.0, 1.0) * min(1.0, 2.0 * w / a); }
float nn(vec3 x, float fr) { vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f); return textureLod(uNoise, (i + f + 0.5) / 64.0, max(0.0, log2(max(gPx2 * fr, 1e-5)) + 0.6)).r; }
void main() {
  vec3 V = uEye.xyz - vP; float dist = length(V); V /= dist;
  gPx2 = dist * uEye.w / max(V.y, 0.06);
  // Concrete, cast in bays.
  float s = uTime.z > 0.5 ? 6.0 : 12.0;
  vec2 b = vP.xz / s, d = (b - floor(b + 0.5)) * s;
  float j = max(fl(d.x, 0.012), fl(d.y, 0.012));
  float m = nn(vec3(vP.x, 1.0, vP.z) * 0.13, 0.13) * 0.45 + nn(vec3(vP.x, 2.0, vP.z) * 0.6, 0.6) * 0.3 + nn(vec3(vP.x, 3.0, vP.z) * 3.1, 3.1) * 0.25;
  vec2 id = floor(b + 0.5);
  vec3 base = vec3(0.265, 0.262, 0.248) * (0.80 + 0.36 * m) * (1.0 + 0.07 * (fract(sin(dot(id, vec2(12.9, 78.2))) * 43758.5) - 0.5)) * (1.0 - 0.45 * j);
  // The hull takes the sky away from the floor under it.
  vec2 c = (uBox0.xz + uBox1.xz) * 0.5, h = (uBox1.xz - uBox0.xz) * 0.5, q = abs(vP.xz - c) - h * vec2(0.72, 0.9);
  float gap = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0), rise = uTime.z > 0.5 ? h.x * 0.35 : h.x * 0.5;
  float ao = mix(0.52, 1.0, smoothstep(-rise, rise * 1.3, gap));
  vec3 col = lit(base, 0.88, 0.0, vec3(0, 1, 0), vec3(0, 1, 0), V, vP, ao, 0.4);
  float L = uBox1.w;
  float f = 1.0 - exp(-max(length(vP.xz - c) - L * 0.9, 0.0) / (L * 7.0));
  o = vec4(mix(col, skyClear(normalize(vec3(-V.x, 0.0, -V.z)), uSun.xyz), f), 1.0);
}`;

// --- To the screen: exposure, the ACES curve, sRGB ----------------------------------------------------------------------
GLSL.postFS = `
uniform sampler2D uHdr; uniform float uPlain; layout(location=0) out vec4 o;
vec3 aces(vec3 c) {   // Stephen Hill's fit of the ACES curve
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  return sat3(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c);
}
vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec3 c = texelFetch(uHdr, ivec2(gl_FragCoord.xy), 0).rgb * uBody.w;
  c = srgb(aces(c));
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  o = vec4(c + (n - 0.5) * (1.0 - uPlain) / 255.0, 1.0);
}`;
