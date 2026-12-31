// Draws the built models in WebGL2, with the shaders in shaders.js. No library, nothing from other sites.
// Two kinds of page use it. On the site (mesh.js is loaded) a model is models/<id>.json and meshes/<name>.glb.gz in the
// folder above the page. On a page made by viewer_gen.py everything stands in packs beside the page.
"use strict";
const FITS = CONFIG.fits;
const SITE = typeof GLB === "object", ROOT = "../";
if (CONFIG.air) for (const f of FITS) f.air = true;
const $ = id => document.getElementById(id);
const canvas = $("view"), statusEl = $("status");
const PHONE = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 900;
const STILL = matchMedia("(prefers-reduced-motion: reduce)").matches;
const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance" });
const HDR = gl && !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
let quality = PHONE ? 0 : 1;

// --- Vectors and matrices (column by column, as WebGL wants them) -------------------------------------------------------
const V = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: a => Math.hypot(a[0], a[1], a[2]), norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};
function matMul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function perspective(fov, aspect, n, f) {
  const t = 1 / Math.tan(fov / 2);
  return new Float32Array([t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]);
}
function viewMat(e, x, y, z) { return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -V.dot(x, e), -V.dot(y, e), -V.dot(z, e), 1]); }
function invert(m) {
  const a = Array.from(m), o = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(a[i * 4 + r]) > Math.abs(a[i * 4 + p])) p = r;
    for (let c = 0; c < 4; c++) { let t = a[c * 4 + i]; a[c * 4 + i] = a[c * 4 + p]; a[c * 4 + p] = t; t = o[c * 4 + i]; o[c * 4 + i] = o[c * 4 + p]; o[c * 4 + p] = t; }
    const d = a[i * 4 + i];
    for (let c = 0; c < 4; c++) { a[c * 4 + i] /= d; o[c * 4 + i] /= d; }
    for (let r = 0; r < 4; r++) if (r !== i) { const k = a[i * 4 + r]; for (let c = 0; c < 4; c++) { a[c * 4 + r] -= k * a[c * 4 + i]; o[c * 4 + r] -= k * o[c * 4 + i]; } }
  }
  return new Float32Array(o);
}

// --- Programs, textures, targets ----------------------------------------------------------------------------------------
const UNIT = { uNoise: 0, uEnv: 1, uShadA: 2, uRawA: 3, uShadB: 4, uRawB: 5, uPal: 6, uSlope: 7, uHull: 8, uRefl: 9, uHdr: 10 };
function program(vs, fs, defs) {
  const p = gl.createProgram(), parts = [[gl.VERTEX_SHADER, GLSL.head + GLSL.waves + vs], [gl.FRAGMENT_SHADER, GLSL.head.replace("\n", "\n" + (defs || "")) + fs]];
  for (const [type, src] of parts) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); p["s" + type] = s; }
  gl.linkProgram(p);
  return p;
}
function finish(p, name) {     // asks for the result only when it is first used, so the compiles can run side by side
  if (p.done) return p;
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const e = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map(t => gl.getShaderInfoLog(p["s" + t])).join("\n") + gl.getProgramInfoLog(p);
    console.error("shader " + name + "\n" + e);
    throw new Error("shader " + name);
  }
  p.u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  gl.useProgram(p);
  for (let i = 0; i < n; i++) {
    const a = gl.getActiveUniform(p, i), l = gl.getUniformLocation(p, a.name);
    if (!l) continue;
    p.u[a.name] = l;
    if (a.name in UNIT) gl.uniform1i(l, UNIT[a.name]);
  }
  const b = gl.getUniformBlockIndex(p, "Frame");
  if (b !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, b, 0);
  p.done = true;
  return p;
}
const P = {};
const SHIP = GLSL.light + GLSL.waves + GLSL.paint;
if (gl) {
  P.hull = program(GLSL.shipVS, SHIP + GLSL.hullPaint + GLSL.shipMain, "#define HULL\n");
  P.surf = program(GLSL.shipVS, SHIP + GLSL.surfPaint + GLSL.shipMain);
  P.glass = program(GLSL.shipVS, SHIP + GLSL.glassMain);
  P.refl = program(GLSL.shipVS, SHIP + GLSL.shipMain, "#define REFLECT\n");
  P.depth = program(GLSL.depthVS, GLSL.depthFS);
  P.pick = program(GLSL.depthVS, GLSL.pickFS);
  P.env = program(GLSL.fullVS, GLSL.envFS);
  P.sky = program(GLSL.fullVS, GLSL.skyFS);
  P.sea = program(GLSL.seaVS, GLSL.light + GLSL.waves + GLSL.seaFS);
  P.floor = program(GLSL.floorVS, GLSL.light + GLSL.floorFS);
  P.post = program(GLSL.fullVS, GLSL.postFS);
}
function use(k) { const p = finish(P[k], k); gl.useProgram(p); return p; }
function bindTex(unit, target, tex, sampler) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); gl.bindSampler(unit, sampler || null); }

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function makeNoise() {         // four tables of chance numbers, 64 a side
  const n = 64, d = new Uint8Array(n * n * n * 4), r = rng(77);
  for (let i = 0; i < d.length; i++) d[i] = r() * 255.99;
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + UNIT.uNoise);
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
  gl.generateMipmap(gl.TEXTURE_3D);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}
function makeSlope() {         // a tile of wind ripples: slopes across and along, and the height
  const n = 256, r = rng(5), h = new Float32Array(n * n), waves = [];
  for (let i = 0; i < 70; i++) {
    const k = 2 + Math.pow(r(), 1.6) * 26, a = (r() - 0.5) * 2.4, kx = Math.round(Math.cos(a) * k), ky = Math.round(Math.sin(a) * k);
    if (kx || ky) waves.push([kx, ky, r() * 6.283, 1 / Math.pow(Math.hypot(kx, ky), 1.35)]);
  }
  const sin = new Float32Array(n * 4 + 1);
  for (let i = 0; i < sin.length; i++) sin[i] = Math.sin(i / n * 6.2831853);
  for (const [kx, ky, p, a] of waves) {
    const o = Math.round(p / 6.2831853 * n);
    for (let y = 0; y < n; y++) { let q = ((y * ky + o) % n + n) % n; const s = ((kx % n) + n) % n; for (let x = 0; x < n; x++) { h[y * n + x] += a * sin[q]; q += s; if (q >= n) q -= n; } }
  }
  let m = 0;
  for (const v of h) m = Math.max(m, Math.abs(v));
  const d = new Uint8Array(n * n * 4);
  let g = 0;
  const sx = new Float32Array(n * n), sy = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    sx[i] = h[y * n + (x + 1) % n] - h[y * n + (x + n - 1) % n]; sy[i] = h[((y + 1) % n) * n + x] - h[((y + n - 1) % n) * n + x];
    g += sx[i] * sx[i] + sy[i] * sy[i];
  }
  g = 3.2 * Math.sqrt(g / (2 * n * n));
  for (let i = 0; i < n * n; i++) { d[i * 4] = Math.max(0, Math.min(255, (sx[i] / g * 0.5 + 0.5) * 255)); d[i * 4 + 1] = Math.max(0, Math.min(255, (sy[i] / g * 0.5 + 0.5) * 255)); d[i * 4 + 2] = (h[i] / m * 0.5 + 0.5) * 255; d[i * 4 + 3] = 255; }
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + UNIT.uSlope);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const an = gl.getExtension("EXT_texture_filter_anisotropic");
  if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
}
function tex2D(fmt, w, h, filter, levels) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + 15);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, levels || 1, fmt, w, h);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, levels ? gl.LINEAR_MIPMAP_LINEAR : filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  return t;
}
const COLOR = () => HDR ? gl.RGBA16F : gl.RGBA8;

let samplerCmp, samplerRaw, frameBuf, ring, ringCount = 0, floorRing, floorCount = 0, envTex, envFbo, envSize = 128, shadows = [], hullTex, palTex, emptyVao, pickFbo;
const frame = new Float32Array(160);
function setup() {
  makeNoise(); makeSlope();
  samplerCmp = gl.createSampler();
  gl.samplerParameteri(samplerCmp, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.samplerParameteri(samplerCmp, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  samplerRaw = gl.createSampler();
  for (const [s, f] of [[samplerCmp, gl.LINEAR], [samplerRaw, gl.NEAREST]]) {
    gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, f); gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, f);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  frameBuf = gl.createBuffer();
  gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuf);
  gl.bufferData(gl.UNIFORM_BUFFER, frame.byteLength, gl.DYNAMIC_DRAW);
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, frameBuf);
  emptyVao = gl.createVertexArray();
  [ring, ringCount] = ringMesh(PHONE ? 128 : 224, PHONE ? 0.052 : 0.030, 3e5);
  [floorRing, floorCount] = ringMesh(64, 0.2, 2500);
  envSize = PHONE ? 64 : 128;
  envTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + UNIT.uEnv);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, envTex);
  gl.texStorage2D(gl.TEXTURE_CUBE_MAP, Math.log2(envSize) + 1, COLOR(), envSize, envSize);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  envFbo = gl.createFramebuffer();
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  for (const size of [[Math.min(PHONE ? 2048 : 4096, max), Math.min(PHONE ? 1024 : 2048, max)], [PHONE ? 1024 : 2048, PHONE ? 1024 : 2048]]) {
    const t = tex2D(gl.DEPTH_COMPONENT24, size[0], size[1], gl.NEAREST), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    shadows.push({ t, f, size, m: new Float32Array(16), info: [1, 1, 0, 0], on: false, key: "" });
  }
  hullTex = gl.createTexture();
  palTex = gl.createTexture();
  pickFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, pickFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex2D(gl.RGBA8, 1, 1, gl.NEAREST), 0);
  const rb = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 1, 1);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
}
function ringMesh(segs, step, rmax) {
  const radii = [];
  for (let i = 1, r = 0; r < rmax; i++) { r = (Math.exp(i * step) - 1) * 8; radii.push(r); }
  const v = new Float32Array((radii.length * segs + 1) * 2), ix = new Uint32Array(radii.length * segs * 6);
  let o = 2, k = 0;
  for (const r of radii) for (let s = 0; s < segs; s++) { const a = s / segs * 6.2831853; v[o++] = Math.cos(a) * r; v[o++] = Math.sin(a) * r; }
  for (let s = 0; s < segs; s++) { ix[k++] = 0; ix[k++] = 1 + s; ix[k++] = 1 + (s + 1) % segs; }
  for (let i = 1; i < radii.length; i++) for (let s = 0; s < segs; s++) {
    const a = 1 + (i - 1) * segs + s, b = 1 + (i - 1) * segs + (s + 1) % segs, c = a + segs, d = b + segs;
    ix[k++] = a; ix[k++] = c; ix[k++] = b; ix[k++] = b; ix[k++] = c; ix[k++] = d;
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix.subarray(0, k), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return [vao, k];
}

// --- Paint slots: the finish of each kind, from KINDS and FINISH in Tools/pf_materials.py ---------------------------------
const linear = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const KIND = { hull: 0, paint: 1, aircraft: 2, metal: 3, ply: 4, cloth: 5, skin: 6, wood: 7, planks: 8, rubber: 9, glass: 10, lino: 11, track: 3, corrugated: 3 };
// rough: the mean of the kind's roughness map times RoughnessMul. bare: BareColor, sRGB.
const FINISH = {
  hull: { rough: 0.578, wear: 0.35 },
  paint: { rough: 0.74, metal: 0.05, wear: 0.42, curv: 6, primer: 1, rust: 0.35, bare: [0.40, 0.39, 0.37], bareRough: 0.5 },
  aircraft: { rough: 0.50, metal: 0.03, wear: 0.14, curv: 10, primer: 0, rust: 0, bare: [0.78, 0.79, 0.80], bareRough: 0.4 },
  ply: { rough: 0.675, wear: 0.4, curv: 6, primer: 0, rust: 0, bare: [0.52, 0.42, 0.30], bareRough: 0.85, bareMetal: 0 },
  metal: { rough: 0.478, metal: 1, wear: 0.4, curv: 8, primer: 0, rust: 0.15, bare: [0.50, 0.50, 0.51], bareRough: 0.35, rub: 0 },
  track: { rough: 0.55, metal: 1, wear: 0.5, curv: 10, primer: 0, rust: 0.3, rub: 0 },
  cloth: { rough: 0.9 }, skin: { rough: 0.6 }, wood: { rough: 0.82 }, planks: { rough: 0.82 }, rubber: { rough: 0.85 }, lino: { rough: 0.52 }, glass: { rough: 0.05 },
};
const palette = new Map(), palRows = [];
let palDirty = true;
function slot(name, c) {
  if (palette.has(name)) return palette.get(name);
  const hex = /_([0-9A-F]{6})$/i.exec(name);                                  // the tank and submarine kits write every base colour as white: the name has the true one,
  if (hex && c[0] + c[1] + c[2] > 2.999) c = [0, 2, 4].map(i => linear(parseInt(hex[1].slice(i, i + 2), 16) / 255));     // and the first model aboard sets it for all
  let kind = (/^PF_([a-z]+)_/.exec(name) || [0, "paint"])[1];
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  if (kind === "linoleum") kind = "lino";
  if (kind === "rubber" && c[0] > 1.6 * c[2] && lum > 0.03) kind = "lino";     // the Japanese decks' brown linoleum, which older recipes call rubber
  const f = FINISH[kind] || { rough: 0.8 }, b = (f.bare || [0.46, 0.45, 0.43]).map(linear);
  let metal = f.metal || 0;
  if (metal === 1) { const l = 0.2126 * Math.pow(c[0], 1 / 2.2) + 0.7152 * Math.pow(c[1], 1 / 2.2) + 0.0722 * Math.pow(c[2], 1 / 2.2); metal = Math.min(Math.max(l / 0.5, 0.3), 1); }
  const i = palRows.length;
  palRows.push([c[0], c[1], c[2], KIND[kind] === undefined ? 9 : KIND[kind], f.rough, metal, f.bareMetal === undefined ? 1 : f.bareMetal, f.wear || 0,
    f.curv || 6, f.primer === undefined ? 1 : f.primer, f.bareRough || 0.55, f.rust === undefined ? 0.4 : f.rust, b[0], b[1], b[2], f.rub === undefined ? 0.1 : f.rub]);
  palette.set(name, i);
  palDirty = true;
  return i;
}
function uploadPalette() {
  if (!palDirty) return;
  palDirty = false;
  gl.activeTexture(gl.TEXTURE0 + UNIT.uPal);
  gl.bindTexture(gl.TEXTURE_2D, palTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, palRows.length, 0, gl.RGBA, gl.FLOAT, new Float32Array(palRows.flat()));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
}

// --- Packs and meshes ---------------------------------------------------------------------------------------------------
// One entry a line, "key<TAB>text". CONFIG.where says which pack holds a key, so only the packs of the fit on show are fetched.
const packCache = {}, meshCache = {};
function loadPack(i) {
  if (!packCache[i]) {
    const u = "p/pack" + i + ".txt";
    packCache[i] = fetch(u).then(r => { if (!r.ok) throw new Error(u); return r.text(); }).then(text => {
      const map = {};
      for (let o = 0; o < text.length;) {
        let e = text.indexOf("\n", o);
        if (e < 0) e = text.length;
        const t = text.indexOf("\t", o);
        if (t > o && t < e) map[text.slice(o, t)] = text.slice(t + 1, e);
        o = e + 1;
      }
      return map;
    });
    packCache[i].catch(() => { delete packCache[i]; });
  }
  return packCache[i];
}
async function entry(key) {
  const m = await loadPack(CONFIG.where[key]), s = m[key];
  if (s === undefined) throw new Error(key);
  delete m[key];               // read once: the text need not stay in memory
  return s;
}
async function packMesh(name) {
  const n = CONFIG.parts[name] || 1, bins = [];
  for (let i = 0; i < n; i++) bins.push(atob(await entry(name + "#" + i)));
  const buf = new Uint8Array(bins.reduce((a, s) => a + s.length, 0));
  let o = 0;
  for (const b of bins) { for (let i = 0; i < b.length; i++) buf[o + i] = b.charCodeAt(i); o += b.length; }
  return decodeMesh(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
// The site's meshes are read by workers (mesh.js); the hull has one to itself and is asked for first.
const crew = [], asked = new Map();
let asks = 0;
function worker(i) {
  if (crew[i] === undefined) {
    try {
      const w = crew[i] = new Worker(document.querySelector('script[src*="mesh.js"]').src);
      w.onmessage = e => { const a = asked.get(e.data.n); if (!a) return; if (e.data.part !== undefined) { a.say(e.data.part); return; } asked.delete(e.data.n); if (e.data.bad) a.no(new Error(e.data.bad)); else a.yes(e.data.d); };
      w.onerror = () => { crew[i] = null; for (const [n, a] of asked) if (a.w === i) { asked.delete(n); a.here().then(a.yes, a.no); } };
    } catch (e) { crew[i] = null; }
  }
  return crew[i];
}
function siteMesh(name, cut, high) {
  const url = new URL(ROOT + "meshes/" + name + ".glb.gz", location.href).href, say = part => { if (!high) return; told(name, part); if (part > 0.92 && nearly.has(name)) nearly.get(name)(); };
  const n = ++asks, i = high ? 0 : 1 + n % (PHONE || (navigator.hardwareConcurrency || 4) < 6 ? 1 : 2), w = worker(i), here = () => GLB.load(url, cut, say, high);
  if (!w) return here();
  return new Promise((yes, no) => { asked.set(n, { yes, no, say, here, w: i }); w.postMessage({ n, url, cut, high }); });
}
const nearly = new Map();      // by the name of a hull: called when most of it has come
let told = () => {};           // called with the name of a hull and how far it has come, 0..1
function loadMesh(name, cut, high) {
  if (!meshCache[name]) {
    const c = meshCache[name] = (SITE ? siteMesh(name, cut, high) : packMesh(name)).then(d => { if (!d) return null; c.got = upload(d); c.got.name = name; return c.got; });
    c.catch(() => { delete meshCache[name]; });
    if (high) c.near = new Promise(yes => { nearly.set(name, yes); c.then(yes, yes); });
  }
  return meshCache[name];
}
function upload(d) {           // the paints get their slots, the tables go to the graphics card
  const u8 = new Uint8Array(d.vb);
  let o = 13;
  for (const p of d.prims) { const m = slot(p.m, p.c); for (let i = 0; i < p.nv; i++, o += 16) u8[o] = m; }
  const v = gl.createBuffer(), e = gl.createBuffer(), wide = d.ix.BYTES_PER_ELEMENT;
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, v); gl.bufferData(gl.ARRAY_BUFFER, d.vb, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, e); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.ix, gl.STATIC_DRAW);
  return { v, e, type: wide === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, wide, range: d.range, ni: d.ni, lo: d.lo, size: d.size, dim: d.dim || d.size, hb: d.hb, top: d.top, strips: d.strips, hawse: d.hawse,
    bytes: d.vb.byteLength + d.ix.byteLength, users: 0 };
}
function decodeMesh(raw) {     // the layout is written by encode in viewer_gen.py
  const b = new Uint8Array(raw), hl = new DataView(raw).getUint32(0, true), h = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + hl)));
  let o = 4 + hl, base = 0, at = 0;
  const nv = h.prims.reduce((a, p) => a + p.nv, 0), ni = h.prims.reduce((a, p) => a + p.ni, 0);
  const vb = new ArrayBuffer(nv * 16), u16 = new Uint16Array(vb), u8 = new Uint8Array(vb), ix = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  const range = [[0, 0], [0, 0], [0, 0]];
  const s16 = (n, at16, shift) => { let v = 0; for (let i = 0; i < n; i++) { const z = b[o + i] | (b[o + n + i] << 8); v = (v + ((z >>> 1) ^ -(z & 1))) & 0xffff; u16[(base + i) * 8 + at16] = v << shift; } o += 2 * n; };
  const s8 = (n, at8) => { let v = 0; for (let i = 0; i < n; i++) { v = (v + b[o + i]) & 255; u8[(base + i) * 16 + at8] = v; } o += n; };
  for (const p of h.prims) {
    const n = p.nv, k = /^PF_([a-z]+)/.exec(p.m), fam = k && k[1] === "hull" ? 0 : k && k[1] === "glass" ? 2 : 1;
    s16(n, 0, 0); s16(n, 1, 0); s16(n, 2, 0);
    s16(n, 4, 6); s16(n, 5, 6);
    s8(n, 6); s8(n, 7); s8(n, 12);
    let high = 0;
    for (let i = 0; i < p.ni; i++) { const c = b[o + i] | (b[o + p.ni + i] << 8) | (b[o + 2 * p.ni + i] << 16); ix[at + i] = base + (c ? high - c : high++); }
    o += 3 * p.ni;
    if (!range[fam][1]) range[fam][0] = at;
    range[fam][1] += p.ni;
    base += n; at += p.ni;
  }
  return { vb, ix, nv, ni, range, lo: h.lo, size: V.sub(h.hi, h.lo), prims: h.prims };
}

// --- A model: its tree of parts, drawn by mesh with one matrix for each place it stands ------------------------------------
const models = {}, trees = {};
let stamp = 0;
function treeOf(id) {          // { box, nodes } of a model: path, parent, mesh, b (three columns: the axes), o (its place)
  if (!trees[id]) {
    trees[id] = SITE ? fetch(ROOT + "models/" + id + ".json").then(r => { if (!r.ok) throw new Error(id + ": " + r.status); return r.json(); })
      // AAFar is the far view's own copy of the light guns.
      .then(m => ({ box: m.aabb, nodes: m.nodes.filter(n => n.path && n.path !== "AAFar").map(n => ({ path: n.path, parent: n.parent, mesh: n.mesh || "", b: n.basis, o: n.origin, vis: n.visible !== false })) }))
      : entry("json:" + id).then(s => ({ box: FITS.find(f => f.id === id).box, nodes: JSON.parse(s).map(([path, parent, mesh, b, o, vis]) => ({ path, parent, mesh, b, o, vis })) }));
    trees[id].catch(() => { delete trees[id]; });
  }
  return trees[id];
}
// A set of parts drawn together: a model, or the loads stowed in one. Each mesh joins the picture when it arrives, the hull first.
function assemble(nodes, cutOf) {
  const by = {}, sets = new Map();
  for (const n of nodes) by[n.path] = n;
  for (const n of [...nodes].sort((a, b) => (b.path === "Model") - (a.path === "Model"))) if (n.mesh) { if (!sets.has(n.mesh)) sets.set(n.mesh, { nodes: [], hull: n.path === "Model" }); sets.get(n.mesh).nodes.push(n); }
  const m = { by, nodes, groups: [], inst: gl.createBuffer(), dirty: true, version: 0, want: sets.size, got: 0, lost: 0 };
  let at = 0;
  for (const g of sets.values()) { g.at = at; at += g.nodes.length; }
  m.data = new Float32Array(at * 16);
  // On a slow line the hull goes ahead: the parts set out when most of it is here.
  let near = null;
  const fetchPart = (name, g) => {
    const c = () => loadMesh(name, cutOf(g.nodes[0]), g.hull);
    if (near) return near.then(c);
    const first = c();
    near = SITE && g.hull && meshCache[name].near;
    return first;
  };
  const wait = [...sets].map(([name, g]) => fetchPart(name, g).then(mesh => {
    if (m.gone) return;
    m.got++;
    if (!mesh) return;
    g.mesh = mesh; mesh.users++;
    g.vao = gl.createVertexArray();
    gl.bindVertexArray(g.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.v);
    for (let i = 0; i < 4; i++) gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 16, 0);
    gl.vertexAttribPointer(1, 2, gl.UNSIGNED_BYTE, true, 16, 6);
    gl.vertexAttribPointer(2, 2, gl.UNSIGNED_SHORT, true, 16, 8);
    gl.vertexAttribPointer(3, 2, gl.UNSIGNED_BYTE, false, 16, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.inst);
    for (let i = 0; i < 4; i++) { gl.enableVertexAttribArray(4 + i); gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, 64, g.at * 64 + i * 16); gl.vertexAttribDivisor(4 + i, 1); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.e);
    gl.bindVertexArray(null);
    m.groups.push(g);
    m.dirty = true;
    wake();
    if (m.tell) m.tell();
  }));
  m.hull = wait[0] || Promise.resolve();
  m.hull.catch(() => {});
  m.all = Promise.all(wait.map((w, i) => i ? w.catch(e => { m.lost++; console.error(e); }) : w));
  m.all.catch(() => {});
  return m;
}
async function modelOf(f) {
  const { box, nodes } = await treeOf(f.id);
  if (!models[f.id]) {
    f.box = box;
    models[f.id] = assemble(nodes, n => SITE && !f.air && n.path === "Model" ? [box[2], box[2] + box[5]] : null);
    models[f.id].f = f;
  }
  models[f.id].used = ++stamp;
  return models[f.id];
}
function release(m) {
  m.gone = true;
  for (const g of m.groups) { g.mesh.users--; gl.deleteVertexArray(g.vao); }
  gl.deleteBuffer(m.inst);
  m.groups = [];
}
function makeRoom() {          // the models looked at longest ago leave the graphics card when it has too much to hold
  const cap = PHONE ? 90e6 : 500e6, have = () => Object.values(meshCache).reduce((a, c) => a + (c.got ? c.got.bytes : 0), 0);
  const sweep = () => { for (const [k, c] of Object.entries(meshCache)) if (c.got && c.got.users < 1) { gl.deleteBuffer(c.got.v); gl.deleteBuffer(c.got.e); delete meshCache[k]; } };
  if (have() <= cap) return;
  sweep();
  for (const m of Object.values(models).sort((a, b) => a.used - b.used)) {
    if (have() <= cap) return;
    if (m === current || m.got < m.want) continue;
    release(m);
    delete models[m.f.id];
    sweep();
  }
}
const on = { gear: true, stores: true };
const off = new Set();         // paths the page has taken out of the picture
const isOff = p => { for (const q of off) if (p === q || p.startsWith(q + "/")) return true; return false; };
const STORES = /(^|\/)(Stores[LR]?|Torpedo|Ohka)(\/|$)/;      // under a folding wing too: WingL/StoresL
// GearUp: the wheels and doors as they lie in flight. It stands for GearDown when the wheels are up.
function hiddenPart(p) { return isOff(p) || (on.gear ? /^GearUp(\/|$)/ : /^(GearDown|Cradle)(\/|$)/).test(p) || (!on.stores && STORES.test(p)); }
function placeParts(m) {       // walks the tree: every part's matrix, then the table of places for each mesh
  const world = { "": [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] };
  const get = n => {
    if (world[n.path]) return world[n.path];
    const p = m.by[n.parent] ? get(m.by[n.parent]) : world[""];
    let b = n.b;               // three columns: x axis, y axis, z axis
    if (propTurn && /^Prop\d*$/.test(n.path)) {
      const c = Math.cos(propTurn), s = Math.sin(propTurn), q = b;
      b = [0, 1, 2].map(i => q[i] * c + q[3 + i] * s).concat([0, 1, 2].map(i => q[3 + i] * c - q[i] * s), q.slice(6));
    }
    const w = [];
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) w.push(p[r] * b[c * 3] + p[3 + r] * b[c * 3 + 1] + p[6 + r] * b[c * 3 + 2]);
    for (let r = 0; r < 3; r++) w.push(p[r] * n.o[0] + p[3 + r] * n.o[1] + p[6 + r] * n.o[2] + p[9 + r]);
    return world[n.path] = w;
  };
  for (const g of m.groups) {
    let k = 0;
    // 1 for the ship's own body and anything else big enough to be plated.
    const s = g.mesh.dim, many = g.nodes.length > 1, big = Math.max(s[0], s[1], s[2]) > 7 ? 1 : 0;
    g.nodes.forEach((n, i) => {
      if (!n.vis || hiddenPart(n.path)) return;
      const w = get(n), o = (g.at + k++) * 16;
      m.data.set([w[0], w[3], w[6], w[9], w[1], w[4], w[7], w[10], w[2], w[5], w[8], w[11], many ? i * 7.31 % 53 : 0, many ? i * 3.17 % 31 : 0, many ? i * 11.7 % 47 : 0, big], o);
    });
    g.shown = k;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, m.inst);
  gl.bufferData(gl.ARRAY_BUFFER, m.data, gl.DYNAMIC_DRAW);
  m.dirty = false;
  m.version++;
}
// The loads stowed in the ship, and the ship drawn as if of glass to see them: for the loading page.
let cargo = null, ghost = false;
const scene = () => cargo ? [current, cargo] : [current], solid = () => ghost ? (cargo ? [cargo] : []) : scene();
function drawAll(p, ms, fams) { for (const m of ms) drawModel(p, m, fams); }
function drawModel(p, m, fams) {
  for (const g of m.groups) {
    if (!g.shown) continue;
    const r = g.mesh.range;
    let bound = false;
    const draw = (from, n) => {
      if (!n) return;
      if (!bound) { gl.bindVertexArray(g.vao); gl.uniform3fv(p.u.uLo, g.mesh.lo); gl.uniform3fv(p.u.uSize, g.mesh.size); bound = true; }
      gl.drawElementsInstanced(gl.TRIANGLES, n, g.mesh.type, from * g.mesh.wide, g.shown);
    };
    if (fams === "all") draw(0, r[0][1] + r[1][1]); else if (fams === "glass too") draw(0, g.mesh.ni); else for (const f of fams) draw(r[f][0], r[f][1]);
  }
}

// --- Light --------------------------------------------------------------------------------------------------------------
const state = { sunUp: 38, sunFrom: 300, water: true, worn: true, spin: false, props: false };
const BR = [0.0487, 0.1134, 0.2780], BM = 0.030, OZ = [0.012, 0.046, 0.001];
function skyOf(d, s) {         // skyClear in shaders.js
  const h = Math.max(d[1], 0), mu = V.dot(d, s), X = 1 / (h + 0.09 * Math.exp(-h * 9) + 0.012), Xs = 1 / (Math.max(s[1], 0) + 0.06);
  const pr = 0.0597 * (1 + mu * mu), g = 0.76, pm = 0.0796 * (1 - g * g) / Math.pow(1 + g * g - 2 * g * mu, 1.5), t = Math.min(Math.max((s[1] + 0.12) / 0.47, 0), 1), k = t * t * (3 - 2 * t);
  return [0, 1, 2].map(i => {
    const b = BR[i] + BM, T = Math.exp(-b * X), Ts = Math.exp(-(b + OZ[i]) * Xs * 0.75);
    return ((BR[i] * pr + BM * pm) / b * Ts * SKY_ONE + [0.030, 0.034, 0.044][i] * (0.4 + 0.6 * Ts) * k * SKY_MANY) * (1 - T);
  });
}
const SKY_ONE = 15, SKY_MANY = 7, FILL = 1.35;      // FILL: the shaded side a little lighter than the sky alone makes it, to see the model
let light = null;
function sunDir() {
  const e = state.sunUp * Math.PI / 180, a = state.sunFrom * Math.PI / 180;      // 0: over the bow, 90: over the starboard beam
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}
function lightUp() {
  const s = sunDir(), Xs = 1 / (Math.max(s[1], 0) + 0.06), sun = [0, 1, 2].map(i => 4.1 * Math.exp(-(BR[i] + BM) * Xs * 0.92));
  const sea = state.water && !current.f.air, sh = Array.from({ length: 9 }, () => [0, 0, 0]);
  const n = 700, up = [0, 0, 0], dirs = [];
  for (let i = 0; i < n; i++) { const y = 1 - (i + 0.5) / n, r = Math.sqrt(1 - y * y), a = i * 2.399963; const d = [Math.cos(a) * r, y, Math.sin(a) * r], c = skyOf(d, s); dirs.push([d, c]); for (let k = 0; k < 3; k++) up[k] += c[k] * y * 2 / n; }
  const total = [0, 1, 2].map(k => up[k] + sun[k] * Math.max(s[1], 0));
  // What comes up from below: the sea's own colour, or light thrown back by the floor.
  const body = [0.0055, 0.0225, 0.034].map((c, k) => c * total[k]), ground = sea ? body : [0.24, 0.235, 0.22].map((c, k) => c * total[k] * (current.f.air ? 0.8 : 0.9));
  const add = (d, c, w) => {
    const [x, y, z] = d, b = [1, y, z, x, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y];
    for (let i = 0; i < 9; i++) for (let k = 0; k < 3; k++) sh[i][k] += b[i] * c[k] * w;
  };
  const w = 2 * Math.PI / n;
  for (const [d, c] of dirs) {
    add(d, c, w);
    const f = sea ? 0.02 + 0.98 * Math.pow(1 - Math.min(d[1] * 1.4, 1), 5) : 0;
    add([d[0], -d[1], d[2]], ground.map((g, k) => g + (c[k] - g) * f * 0.8), w);
  }
  const K = [0.0795775, 0.238732 * 2 / 3, 0.238732 * 2 / 3, 0.238732 * 2 / 3, 1.193662 / 4, 1.193662 / 4, 0.099472 / 4, 1.193662 / 4, 0.298416 / 4];
  sh.forEach((c, i) => c.forEach((_, k) => { c[k] *= K[i] * FILL; }));
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  light = { s, sun, sh, body, ground, exposure: 1.16 * Math.pow(2.6 / Math.max(lum(up) + lum(sun) * (0.35 + 0.65 * Math.max(s[1], 0)), 0.05), 0.62) };
  drawEnv();
  for (const q of shadows) q.key = "";
}
const FACES = [[[0, 0, -1], [0, -1, 0], [1, 0, 0]], [[0, 0, 1], [0, -1, 0], [-1, 0, 0]], [[1, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]]];
function drawEnv() {
  fillFrame(1, 1);
  const p = use("env");
  gl.bindFramebuffer(gl.FRAMEBUFFER, envFbo);
  gl.viewport(0, 0, envSize, envSize);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  gl.bindVertexArray(emptyVao);
  bindTex(UNIT.uEnv, gl.TEXTURE_CUBE_MAP, null);
  gl.uniform1f(p.u.uFace, envSize); gl.uniform3fv(p.u.uGround, light.ground);
  FACES.forEach((f, i) => {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, envTex, 0);
    gl.uniform3fv(p.u.uFx, f[0]); gl.uniform3fv(p.u.uFy, f[1]); gl.uniform3fv(p.u.uFz, f[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  });
  bindTex(UNIT.uEnv, gl.TEXTURE_CUBE_MAP, envTex);
  gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
}

function drawShadow(i, m, center, half) {
  // The map lies along the ship, so none of it is wasted on the empty sea abeam.
  const q = shadows[i], s = light.s, box = m.f.box;
  let x = V.sub([0, 0, 1], V.mul(s, s[2]));
  x = V.len(x) < 0.05 ? [1, 0, 0] : V.norm(x);
  const y = V.cross(s, x), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let c = 0; c < 8; c++) {
    const v = [box[0] + (c & 1 ? box[3] : 0), box[1] + (c & 2 ? box[4] : 0), box[2] + (c & 4 ? box[5] : 0)], e = [V.dot(v, x), V.dot(v, y), V.dot(v, s)];
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], e[k]); hi[k] = Math.max(hi[k], e[k]); }
  }
  if (center) { const e = [V.dot(center, x), V.dot(center, y)]; for (let k = 0; k < 2; k++) { lo[k] = e[k] - half; hi[k] = e[k] + half; } }
  else for (let k = 0; k < 2; k++) { const d = (hi[k] - lo[k]) * 0.01 + 0.3; lo[k] -= d; hi[k] += d; }
  const near = hi[2] + 1, far = lo[2] - 1, range = near - far, sx = 2 / (hi[0] - lo[0]), sy = 2 / (hi[1] - lo[1]);
  q.m = new Float32Array([x[0] * sx, y[0] * sy, -s[0] * 2 / range, 0, x[1] * sx, y[1] * sy, -s[1] * 2 / range, 0, x[2] * sx, y[2] * sy, -s[2] * 2 / range, 0,
    -(hi[0] + lo[0]) * sx / 2, -(hi[1] + lo[1]) * sy / 2, (near + far) / range, 1]);
  const texel = Math.max((hi[0] - lo[0]) / q.size[0], (hi[1] - lo[1]) / q.size[1]);
  q.info = [texel, range, 1 / (hi[0] - lo[0]), 1 / (hi[1] - lo[1])];
  q.on = true;
  const p = use("depth");
  for (const u of [UNIT.uShadA, UNIT.uRawA, UNIT.uShadB, UNIT.uRawB]) bindTex(u, gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, q.f);
  gl.viewport(0, 0, q.size[0], q.size[1]);
  gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
  gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(p.u.uM, false, q.m);
  drawAll(p, solid(), "all");
  gl.disable(gl.POLYGON_OFFSET_FILL);
}

// --- Camera -------------------------------------------------------------------------------------------------------------
const cam = { yaw: 0, pitch: 0.3, dist: 300, at: [0, 5, 0], goal: null };
let L = 100, fov = 0.56, W = 1, H = 1, dpr = 1, scaleDown = 1;
let aside = 0, lift = 0;       // how far the middle of the view stands right of and above the window's, in half widths and heights: clear of a panel
cam.goal = { yaw: 0, pitch: 0.3, dist: 300, at: [0, 5, 0] };
function eyeOf(c) { const p = Math.cos(c.pitch); return V.add(c.at, V.mul([Math.sin(c.yaw) * p, Math.sin(c.pitch), -Math.cos(c.yaw) * p], c.dist)); }
function lowest() { return 1.2 * Math.min(1, L / 60); }      // the eye keeps this high over the sea
function clampCam(c) {
  const f = current && current.f, up = 1.553;
  c.dist = Math.min(Math.max(c.dist, nearest()), L * 5);
  const wet = !f || (state.water && !f.air);
  c.pitch = Math.min(Math.max(c.pitch, wet ? 0.004 : -1.45), up);
  if (f) {
    const b = f.box, m = 0.15 * L;
    for (let k = 0; k < 3; k++) c.at[k] = Math.min(Math.max(c.at[k], b[k] - (k === 1 ? 0 : m)), b[k] + b[k + 3] + (k === 1 ? 0 : m));
    if (wet) { c.at[1] = Math.max(c.at[1], 0); if (c.at[1] + Math.sin(c.pitch) * c.dist < lowest()) c.pitch = Math.asin(Math.min((lowest() - c.at[1]) / c.dist, 0.99)); }
  }
}
function chosen() { const b = document.querySelector('[data-cam][aria-pressed="true"]'); return b ? b.dataset.cam : ""; }      // the view whose button is on
let framed = null;
// Another fit of the same ship keeps the part one looks at; a ship of another size is shown whole, from the same side.
function frameFit(f, keep) {
  const old = L, g = cam.goal, was = framed;
  framed = f;
  L = Math.max(f.box[3], f.box[5]);
  if (!keep) return;
  if (Math.abs(L / old - 1) > 0.03) { g.at = middle(f); g.dist = Math.max(g.dist * L / old, farOff(chosen() || "q", f)); }
  else if (V.len(V.sub(g.at, middle(was))) < 0.02 * L) { g.at = middle(f); g.dist *= L / old; }
  Object.assign(cam, { dist: g.dist, at: g.at.slice() });
}
function middle(f) {
  const b = f.box, top = b[1] + b[4];
  if (f.air) return [b[0] + b[3] / 2, b[1] + b[4] * 0.5, b[2] + b[5] / 2];
  return state.water ? [0, Math.max(top * 0.22, 0.4), b[2] + b[5] / 2] : [0, b[1] + b[4] * 0.36, b[2] + b[5] / 2];
}
function farOff(kind, f) {      // the distance from which all of a model is in the picture
  const air = f.air, narrow = W < H ? Math.min(2.1, 1.05 * H / W) : 1, wide = Math.max(1, 1.5 / (W / H)) * (W < H ? 0.82 : 1);
  const k = { q: air ? 1.42 : 1.28, r: air ? 1.42 : 1.28, s: air ? 1.55 : 1.42, t: air ? 1.9 : 1.55 }[kind];
  const room = aside > 0 ? Math.max(1, 1.45 * H / (W * (1 - aside))) : 1;      // beside a panel
  return room * k * L * (kind === "q" || kind === "r" ? Math.sqrt(wide * narrow) * (W < H && !air ? 0.86 : 1) : wide);
}
function setCam(kind, jump) {
  const f = current ? current.f : FITS[0], air = f.air;
  const p = { q: [-0.72, air ? 0.30 : 0.165], r: [-2.45, air ? 0.28 : 0.19], s: [-Math.PI / 2, 0.05], t: [-Math.PI / 2, 1.55] }[kind];
  cam.goal = { yaw: p[0], pitch: p[1], dist: farOff(kind, f), at: middle(f) };
  clampCam(cam.goal);
  shortWay();
  if (jump || STILL) Object.assign(cam, { yaw: cam.goal.yaw, pitch: cam.goal.pitch, dist: cam.goal.dist, at: cam.goal.at.slice() });
  pressed("cam", kind);
}
function shortWay() { while (cam.goal.yaw - cam.yaw > Math.PI) cam.yaw += 2 * Math.PI; while (cam.goal.yaw - cam.yaw < -Math.PI) cam.yaw -= 2 * Math.PI; }
function pressed(group, kind) { for (const b of document.querySelectorAll("[data-" + group + "]")) b.setAttribute("aria-pressed", String(b.dataset[group] === kind)); }

const fingers = new Map();
let lastTap = 0, moved = 0;
function basis(c) { const z = V.norm(V.sub(eyeOf(c), c.at)), x = V.norm(V.cross([0, 1, 0], z)); return [x, V.cross(z, x), z]; }
function pan(dx, dy, far = cam.goal.dist) { const [x, y] = basis(cam.goal), k = far * 2 * Math.tan(fov / 2) / canvas.clientHeight; cam.goal.at = V.add(cam.goal.at, V.add(V.mul(x, -dx * k), V.mul(y, dy * k))); }
function nearest() { return Math.max(L * 0.006, 0.7); }
// The point of the model at a place in the window, or null: a cockpit's glass counts, and for the hull under water the
// ship's side above that place is taken. With the hull drawn as glass the loads in it come first.
function pointAt(px, py, again) {
  if (!current) return null;
  const r = canvas.getBoundingClientRect(), nx = (px - r.left) / r.width * 2 - 1, ny = 1 - (py - r.top) / r.height * 2, m = matrices();
  const one = new Float32Array([1e3, 0, 0, 0, 0, 1e3, 0, 0, 0, 0, 1, 0, -nx * 1e3, -ny * 1e3, 0, 1]), vp = matMul(one, m.vp), c = new Uint8Array(4);
  for (const q of scene()) if (q.dirty) placeParts(q);
  for (const set of ghost && cargo ? [solid(), scene()] : [scene()]) {
    const p = use("pick");
    gl.bindFramebuffer(gl.FRAMEBUFFER, pickFbo);
    gl.viewport(0, 0, 1, 1);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(p.u.uM, false, vp);
    drawAll(p, set, "glass too");
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, c);
    const d = (c[0] / 255 + c[1] / 255 / 255 + c[2] / 255 / 65025) * 4000;
    if (c[0] === 255 || d > L * 12) continue;
    const [x, y, z] = basis(cam), t = Math.tan(fov / 2), e = eyeOf(cam), ray = V.sub(V.add(V.mul(x, (nx - aside) * t * W / H), V.mul(y, (ny - lift) * t)), z);
    const hit = V.add(e, V.mul(ray, d));
    if (hit[1] > -0.05 || !state.water || current.f.air) return hit;
    if (again) return null;
    const q = [hit[0], 0.5, hit[2]], at = i => m.vp[i] * q[0] + m.vp[4 + i] * q[1] + m.vp[8 + i] * q[2] + m.vp[12 + i];
    return pointAt(r.left + (at(0) / at(3) + 1) * r.width / 2, r.top + (1 - at(1) / at(3)) * r.height / 2, true);
  }
  return null;
}
// What a zoom goes to: the model under the pointer, else what stands in the middle of the view. Kept while the zoom lasts.
let aim = { t: -1e9 };
function aimAt(px, py) {
  const r = canvas.getBoundingClientRect(), t = performance.now(), mx = r.left + r.width / 2 * (1 + aside), my = r.top + r.height / 2 * (1 - lift);
  const x = px === undefined ? mx : px, y = py === undefined ? my : py;
  if (t - aim.t > 400 || Math.hypot(x - aim.x, y - aim.y) > 12) aim = { p: pointAt(x, y) || pointAt(mx, my), x, y };
  aim.t = t;
  return aim.p;
}
function wayTo(p) { return V.dot(V.sub(eyeOf(cam.goal), p), basis(cam.goal)[2]); }
// The eye goes to k times its way from p, a point that keeps its place in the picture. So a zoom ends in front of the
// model's own surface, and never in the sea behind it or inside the hull.
function zoomTo(p, k) {
  const g = cam.goal, low = nearest(), y = (p || g.at)[1], h = eyeOf(g)[1];
  let q = Math.min(Math.max(g.dist * k, low), L * 5) / g.dist;
  if (p && q < 1) q = Math.max(q, Math.min(1, 0.7 * low / Math.max(wayTo(p), 1e-3)));
  // Down at the sea it ends where the eye would dip under: the view must not tip over to stay dry.
  if (q < 1 && state.water && !(current && current.f.air) && y < lowest() && h > y) q = Math.max(q, Math.min(1, (lowest() - y) / (h - y)));
  g.dist *= q;
  if (p) g.at = V.add(p, V.mul(V.sub(g.at, p), q));
  clampCam(g);
}
function zoom(k, px, py) { zoomTo(k < 1 ? aimAt(px, py) : null, k); }
let pinch = null;              // the point of the model between two fingers
canvas.addEventListener("pointerdown", e => {
  canvas.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, b: e.button, sx: e.clientX, sy: e.clientY });
  if (fingers.size === 1) moved = 0;
  if (fingers.size === 2) { const [a, b] = [...fingers.values()], r = canvas.getBoundingClientRect(); pinch = pointAt((a.x + b.x) / 2, (a.y + b.y) / 2) || pointAt(r.left + r.width / 2, r.top + r.height / 2); }
});
canvas.addEventListener("pointermove", e => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  const dx = e.clientX - f.x, dy = e.clientY - f.y, g = cam.goal;
  moved += Math.abs(dx) + Math.abs(dy);
  if (fingers.size === 1) {
    if (f.b === 2 || f.b === 1 || e.shiftKey || e.ctrlKey) pan(dx, dy);
    else { const k = 3.4 / Math.min(canvas.clientHeight, 900); g.yaw -= dx * k; g.pitch += dy * k; }
  } else if (fingers.size === 2) {
    const [a, b] = [...fingers.values()], o = f === a ? b : a, d0 = Math.hypot(f.x - o.x, f.y - o.y), d1 = Math.hypot(e.clientX - o.x, e.clientY - o.y);
    pan(dx / 2, dy / 2, pinch ? Math.max(wayTo(pinch), 0.1) : g.dist);
    if (d0 > 8 && d1 > 8) zoomTo(pinch, d0 / d1);
  }
  f.x = e.clientX; f.y = e.clientY;
  clampCam(g);
  if (moved > 6) pressed("cam", "");
  wake();
});
function up(e) {
  const f = fingers.get(e.pointerId);
  fingers.delete(e.pointerId);
  if (f && e.type === "pointerup" && moved < 8 && f.b === 0) {
    const t = performance.now();
    if (t - lastTap < 380) { lookAt(e.clientX, e.clientY); lastTap = 0; } else lastTap = t;
  }
}
canvas.addEventListener("pointerup", up);
canvas.addEventListener("pointercancel", up);
canvas.addEventListener("contextmenu", e => e.preventDefault());
canvas.addEventListener("wheel", e => { e.preventDefault(); const d = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY; zoom(Math.exp(Math.max(-240, Math.min(240, d)) * 0.0011), e.clientX, e.clientY); pressed("cam", ""); wake(); }, { passive: false });
canvas.addEventListener("keydown", e => {
  const g = cam.goal, k = { ArrowLeft: () => { g.yaw += 0.08; }, ArrowRight: () => { g.yaw -= 0.08; }, ArrowUp: () => { g.pitch += 0.05; }, ArrowDown: () => { g.pitch -= 0.05; }, "+": () => zoom(0.88), "=": () => zoom(0.88), "-": () => zoom(1.14) }[e.key];
  if (k) { k(); clampCam(g); e.preventDefault(); pressed("cam", ""); wake(); }
});
function lookAt(px, py) {      // the point on the model under a double click becomes the point turned about
  const p = pointAt(px, py);
  if (!p) return;
  const d = V.dot(V.sub(eyeOf(cam), p), basis(cam)[2]);
  cam.goal.at = p;
  cam.goal.dist = Math.min(cam.goal.dist, Math.max(d * 0.45, L * 0.03));
  clampCam(cam.goal);
  pressed("cam", "");
  wake();
}

// --- The picture ----------------------------------------------------------------------------------------------------------
let targets = null, current = null, propTurn = 0, seaClock = 0, lastFrame = 0, slow = 0, fast = 0, still = 0;
function makeTargets(w, h) {
  if (targets) { for (const t of targets.tex) gl.deleteTexture(t); for (const r of targets.rb) gl.deleteRenderbuffer(r); for (const f of [targets.ms, targets.flat, targets.mir]) gl.deleteFramebuffer(f); }
  const samples = Math.min(4, gl.getInternalformatParameter(gl.RENDERBUFFER, COLOR(), gl.SAMPLES)[0] || 0);
  const rb = [gl.createRenderbuffer(), gl.createRenderbuffer(), gl.createRenderbuffer()], ms = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, ms);
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb[0]); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, COLOR(), w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb[0]);
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb[1]); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb[1]);
  const hdr = tex2D(COLOR(), w, h, gl.NEAREST), flat = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, flat);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, hdr, 0);
  const rw = Math.max(1, w >> 1), rh = Math.max(1, h >> 1), refl = tex2D(COLOR(), rw, rh, gl.LINEAR, Math.max(1, Math.min(6, Math.floor(Math.log2(Math.max(rw, rh))) + 1))), mir = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, mir);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, refl, 0);
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb[2]); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, rw, rh);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb[2]);
  targets = { w, h, rw, rh, ms, flat, mir, hdr, refl, rb, tex: [hdr, refl] };
}
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, PHONE ? 1.6 : 2) * scaleDown;
  W = Math.max(1, Math.round(window.innerWidth * dpr)); H = Math.max(1, Math.round(window.innerHeight * dpr));
  canvas.width = W; canvas.height = H;
  fov = W < H ? 0.72 : 0.56;
  if (gl) makeTargets(W, H);
  wake();
}
function matrices() {
  const e = eyeOf(cam), [x, y, z] = basis(cam), n = Math.max(cam.dist * 0.012, 0.03), v = viewMat(e, x, y, z), p = perspective(fov, W / H, n, 320000);
  p[8] = -aside; p[9] = -lift;
  return { e, v, vp: matMul(p, v), n };
}
const WAVES = [[62, 0.0], [41, 0.42], [27, -0.36], [17, 0.75], [10.5, -0.8], [6.6, 0.28], [4.1, -0.25]].map(([l, a], i) => {
  const k = 2 * Math.PI / l, d = 2.35 + a;
  return [Math.sin(d) * k, Math.cos(d) * k, Math.sqrt(9.81 * k), 0.0052 * l * (i < 2 ? 0.8 : 1)];
});
function fillFrame(vw, vh, m) {
  const f = current.f, b = f.box, sea = state.water && !f.air;
  if (m) { frame.set(m.vp, 0); frame.set([m.e[0], m.e[1], m.e[2], 2 * Math.tan(fov / 2) / vh], 48); }
  frame.set(shadows[0].m, 16); frame.set(shadows[1].m, 32);
  frame.set([...light.s, sea ? 1 : 0], 52);
  frame.set([...light.sun, state.worn ? 1 : 0], 56);
  frame.set([seaClock, Math.min(Math.max(b[5] / 170, 0.09), 1), f.air ? 1 : 0, 11000], 60);
  shadows.forEach((q, i) => frame.set(q.on ? q.info : [1, 1, 0, 0], 64 + i * 4));
  light.sh.forEach((c, i) => frame.set(c, 72 + i * 4));
  WAVES.forEach((w, i) => frame.set(w, 108 + i * 4));
  frame.set([b[0], b[1], b[2], b[1] - (f.air ? 0 : 1.6)], 136); frame.set([b[0] + b[3], b[1] + b[4], b[2] + b[5], L], 140);
  frame.set([f.weld ? 1 : 0, f.athwart ? 1 : 0, f.strips ? 1 : 0, f.wood ? 1 : f.sub ? 2 : 0], 144);
  // Against the sun the eye opens up, or the ship would be a black shape.
  const to = V.norm(V.sub(cam.at, eyeOf(cam))), back = Math.max(0, to[0] * light.s[0] + to[2] * light.s[2]);
  frame.set([...light.body, light.exposure * (1 + 0.55 * back)], 148);
  frame.set([vw, vh, quality, quality > 0.5 && sea ? 1 : 0], 152);
  frame.set(f.hawse ? [f.hawse[0], f.hawse[1], 1, 0] : [0, 0, 0, 0], 156);
  gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuf);
  gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame);
}
function render() {
  const m = current, f = m.f, sea = state.water && !f.air;
  uploadPalette();
  for (const q of scene()) if (q.dirty) placeParts(q);
  if (!light) lightUp();
  gl.clearColor(0, 0, 0, 0);
  // Shadows: the whole model once, and a finer map round the point looked at when that fills the picture.
  const key = f.id + ":" + m.version + (cargo ? ":" + cargo.n + "." + cargo.version : "") + (ghost ? "g" : "");
  if (shadows[0].key !== key) { drawShadow(0, m); shadows[0].key = key; shadows[1].key = ""; }
  const need = cam.dist * Math.tan(fov / 2) * Math.max(1, W / H) * 1.15;
  if (need < L * 0.30) {
    const c = shadows[1], fresh = c.key === key && need <= c.half && need > c.half * 0.4 && V.len(V.sub(c.at, cam.at)) < c.half - need * 0.8;
    if (!fresh) { c.half = need * 1.4; c.at = cam.at.slice(); drawShadow(1, m, c.at, c.half); c.key = key; }
    c.on = true;
  } else { shadows[1].on = false; shadows[1].key = ""; }
  const mats = matrices();
  gl.enable(gl.DEPTH_TEST);
  bindTex(UNIT.uShadA, gl.TEXTURE_2D, shadows[0].t, samplerCmp); bindTex(UNIT.uRawA, gl.TEXTURE_2D, shadows[0].t, samplerRaw);
  bindTex(UNIT.uShadB, gl.TEXTURE_2D, shadows[1].t, samplerCmp); bindTex(UNIT.uRawB, gl.TEXTURE_2D, shadows[1].t, samplerRaw);
  // The ship upside down, for the sea to mirror.
  if (sea && quality > 0.5) {
    fillFrame(targets.rw, targets.rh, mats);
    bindTex(UNIT.uRefl, gl.TEXTURE_2D, null);
    const p = use("refl");
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.mir);
    gl.viewport(0, 0, targets.rw, targets.rh);
    gl.depthMask(true); gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform4f(p.u.uMirror, -1, 1, 0, 0);
    drawAll(p, solid(), "all");
    bindTex(UNIT.uRefl, gl.TEXTURE_2D, targets.refl);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  fillFrame(W, H, mats);
  bindTex(UNIT.uRefl, gl.TEXTURE_2D, targets.refl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, targets.ms);
  gl.viewport(0, 0, W, H);
  gl.depthMask(true); gl.disable(gl.BLEND);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  let p = use("sky");
  gl.depthMask(false); gl.disable(gl.DEPTH_TEST);
  gl.uniformMatrix4fv(p.u.uInv, false, invert(mats.vp)); gl.uniform3fv(p.u.uGround, light.ground);
  gl.bindVertexArray(emptyVao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
  for (const [k, fam] of [["hull", 0], ["surf", 1]]) { p = use(k); gl.uniform4f(p.u.uMirror, 1, 1, 0, 0); drawAll(p, solid(), [fam]); }
  if (sea) {
    p = use("sea");
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.uniform4f(p.u.uMid, cam.at[0], cam.at[2], Math.max(cam.dist * 0.011, 0.05), 0);
    gl.bindVertexArray(ring);
    gl.drawElements(gl.TRIANGLES, ringCount, gl.UNSIGNED_INT, 0);
  } else {
    const y = f.box[1] - (f.air ? 0 : 1.6);
    if (mats.e[1] > y + 0.02) {
      p = use("floor");
      gl.uniform4f(p.u.uMid, f.box[0] + f.box[3] / 2, f.box[2] + f.box[5] / 2, L * 0.12, y);
      gl.bindVertexArray(floorRing);
      gl.drawElements(gl.TRIANGLES, floorCount, gl.UNSIGNED_INT, 0);
    }
  }
  if (ghost) {
    // Of the ship only the skin nearest the eye, thinly over what lies behind it: first its depth, then its paint.
    const skin = () => { for (const [k, fam] of [["hull", 0], ["surf", 1]]) { p = use(k); gl.uniform4f(p.u.uMirror, 1, 0.24, 0, 0); drawModel(p, m, [fam]); } };
    gl.disable(gl.BLEND); gl.depthMask(true); gl.colorMask(false, false, false, false);
    skin();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.colorMask(true, true, true, true); gl.depthFunc(gl.LEQUAL);
    skin();
    gl.depthFunc(gl.LESS);
  }
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
  p = use("glass"); gl.uniform4f(p.u.uMirror, 1, 1, 0, 0);
  if (f.air) { gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT); drawModel(p, m, [2]); gl.cullFace(gl.BACK); drawModel(p, m, [2]); gl.disable(gl.CULL_FACE); } else drawAll(p, scene(), [2]);
  gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.ms); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.flat);
  gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.uniform1f(use("post").u.uPlain, plain ? 1 : 0);
  bindTex(UNIT.uHdr, gl.TEXTURE_2D, targets.hdr);
  gl.bindVertexArray(emptyVao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  bindTex(UNIT.uHdr, gl.TEXTURE_2D, null);
  if (bare) unveil();
}
function wake() { still = 0; }
function tick(now) {
  requestAnimationFrame(tick);
  if (!current || hold) { lastFrame = now; return; }
  const ms = now - lastFrame;
  if (PHONE && ms < 30) return;                                       // 30 pictures a second are enough for a phone
  lastFrame = now;
  const dt = Math.min(ms / 1000, 0.1), g = cam.goal, k = STILL ? 1 : 1 - Math.exp(-dt * 11);
  if (state.spin) { g.yaw += dt * 0.10; wake(); }
  let d = Math.abs(g.yaw - cam.yaw) + Math.abs(g.pitch - cam.pitch) + Math.abs(g.dist / cam.dist - 1) + V.len(V.sub(g.at, cam.at)) / L;
  cam.yaw += (g.yaw - cam.yaw) * k; cam.pitch += (g.pitch - cam.pitch) * k; cam.dist *= Math.pow(g.dist / cam.dist, k);
  for (let i = 0; i < 3; i++) cam.at[i] += (g.at[i] - cam.at[i]) * k;
  if (d > 1e-4) wake();
  const sea = state.water && !current.f.air && !STILL;
  if (state.props) { propTurn += dt * 24; current.dirty = true; wake(); }
  if (sea) seaClock += dt; else if (++still > 3) return;               // nothing moves: the last picture stays
  render();
  // Too slow: fewer pixels first, then no mirror in the sea and plainer paint; on a phone the other way round.
  if (ms > 45 && seen && !coming && document.visibilityState === "visible") { slow += Math.min(ms / 45, 12); if (slow > 36) { slow = 0; if (scaleDown > (PHONE && quality ? 1 : 0.5)) { scaleDown *= 0.82; resize(); } else quality = 0; } } else if (slow > 0) slow -= 0.5;
  seen = document.visibilityState === "visible";
}
let seen = false;             // the frame before this one was drawn in sight: only then does the time between them say anything
let plain = false;             // no dither: for small pictures
let hold = false;              // for taking pictures: the page draws only when told to

// --- The page's controls ----------------------------------------------------------------------------------------------------
const fitBox = $("fits");
for (const f of FITS) {
  const b = document.createElement("button");
  b.textContent = f.label;
  b.dataset.fit = f.id;
  b.setAttribute("aria-pressed", "false");
  b.onclick = () => { show(f.id); try { history.replaceState(null, "", "#" + f.id); } catch (e) { /* a page opened from disk */ } };
  fitBox.appendChild(b);
}
fitBox.hidden = FITS.length < 2;
let wanted = null, coming = false;
function say(text, small) { statusEl.hidden = !text; statusEl.textContent = text || ""; statusEl.classList.toggle("small", !!small); }
// The programs are compiled side by side; asking for one before it is done would hold up the page.
let compiled = null;
function programsReady() {
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  return compiled = compiled || (async () => { if (ext) for (const p of Object.values(P)) while (!gl.getProgramParameter(p, ext.COMPLETION_STATUS_KHR)) await new Promise(r => setTimeout(r, 20)); })();
}
function tell(f) {
  $("specTitle").textContent = f.title;
  const dl = $("specList");
  dl.textContent = "";
  for (const r of f.rows) {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = r[0]; dd.textContent = r[1];
    dl.append(dt, dd);
  }
  $("specNote").textContent = f.note || "";
  $("specNote").hidden = !f.note;
}
function hullLine(f, mesh) {   // the shell's outline at the waterline and its deck edge: for the sea and for the stains
  const t = new Float32Array(512), hb = f.hb || (mesh && mesh.hb), top = f.top || (mesh && mesh.top);
  if (hb && !f.air) for (let i = 0; i < 256; i++) { t[i * 2] = hb[i]; t[i * 2 + 1] = top[i]; }
  if (mesh && mesh.strips) f.strips = true;
  if (mesh && mesh.hawse) f.hawse = mesh.hawse;
  gl.activeTexture(gl.TEXTURE0 + UNIT.uHull);
  gl.bindTexture(gl.TEXTURE_2D, hullTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, 256, 1, 0, gl.RG, gl.FLOAT, t);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
}
async function show(id) {
  const f = FITS.find(x => x.id === id);
  wanted = id;
  pressed("fit", id);
  tell(f);
  if (!gl) return;
  coming = true;
  const loading = "Loading " + f.title + "…";
  say(loading);
  try {
    const m = await modelOf(f), body = m.by.Model && m.by.Model.mesh;
    told = (name, part) => { if (wanted === id && coming && name === body && part < 1 && current !== m) say(loading + " " + Math.round(part * 100) + "%"); };
    await Promise.all([m.hull, programsReady()]);
    if (wanted !== id) return;
    const first = !current, hull = m.groups.find(g => g.hull);
    current = m;
    m.dirty = true;
    light = null;
    frameFit(f, !first);
    hullLine(f, hull && hull.mesh);
    if (first) setCam("q", true); else clampCam(cam.goal);
    buttons();
    wake();
    if (View.onShow) View.onShow(id);
    m.tell = () => { if (wanted === id) say(m.got < m.want ? "Fitting out: " + m.got + " of " + m.want + " parts" : "", true); };
    m.tell();
    if (!hold) render();
    await m.all;
    m.tell = null;
    if (wanted !== id) return;
    makeRoom();
    verdict();
    coming = false;
    ahead();
  } catch (e) {
    console.error(e);
    if (models[id] && models[id] !== current) { release(models[id]); delete models[id]; }
    if (wanted !== id) return;
    coming = false;
    say(/^shader/.test(e.message) ? "This device's graphics driver could not draw the page." : typeof DecompressionStream === "undefined" ? "This browser is too old to unpack the models. A current Chrome, Edge, Firefox or Safari shows them."
      : "The model files did not load. Reload the page to try again.");
  }
}
// With the first fit on show, the others of a small page are fetched too, so that changing between them takes no time.
async function ahead() {
  const net = navigator.connection || {};
  if (!SITE || PHONE || net.saveData || CONFIG.fits.reduce((a, f) => a + (f.kb || 5000), 0) > 16000) return;
  for (const f of FITS) {
    await new Promise(r => setTimeout(r, 300));
    if (coming || hold) return;
    try { await (await modelOf(f)).all; } catch (e) { return; }
  }
}
function buttons() {
  const f = current.f, p = new Set(current.nodes.map(n => n.path));
  $("water").hidden = f.air;
  $("gear").hidden = !(p.has("GearDown") || p.has("Cradle"));
  $("gear").textContent = p.has("Cradle") ? "Cradle" : "Wheels";
  $("stores").hidden = ![...p].some(q => STORES.test(q));
  $("stores").textContent = p.has("Ohka") ? "Ohka" : p.has("Torpedo") && !p.has("Stores") ? "Torpedo" : "Stores";
  $("props").hidden = !f.air || !current.nodes.some(n => /^Prop\d*$/.test(n.path) || /^Prop\d*$/.test(n.parent));
  document.querySelector("[data-cam=q]").textContent = f.air ? "Nose quarter" : "Bow quarter";
  document.querySelector("[data-cam=r]").textContent = f.air ? "Tail quarter" : "Stern quarter";
}
for (const b of document.querySelectorAll("[data-cam]")) b.onclick = () => { if (current) setCam(b.dataset.cam); wake(); };
function toggle(id, get, set) { const b = $(id); const say = () => b.setAttribute("aria-pressed", String(get())); b.onclick = () => { set(!get()); say(); wake(); }; say(); }
toggle("water", () => state.water, v => { state.water = v; light = null; if (current) { cam.goal.at[1] = middle(current.f)[1]; clampCam(cam.goal); } });
toggle("spin", () => state.spin, v => { state.spin = v; });
toggle("worn", () => state.worn, v => { state.worn = v; });
toggle("gear", () => on.gear, v => { on.gear = v; if (current) current.dirty = true; });
toggle("stores", () => on.stores, v => { on.stores = v; if (current) current.dirty = true; });
toggle("props", () => state.props, v => { state.props = v; });
function slider(id, key, text) {
  const s = $(id), o = $(id + "Out"), say = () => { o.textContent = text(state[key]); };
  s.value = state[key];
  s.oninput = () => { state[key] = +s.value; light = null; say(); wake(); };
  say();
}
const FROM = ["the bow", "the starboard bow", "the starboard beam", "the starboard quarter", "the stern", "the port quarter", "the port beam", "the port bow"];
slider("sunUp", "sunUp", v => v + "°");
slider("sunFrom", "sunFrom", v => "from " + FROM[Math.round(v / 45) % 8]);
if (matchMedia("(max-width: 760px), (max-height: 500px)").matches) {      // as in viewer.css: a phone, upright or on its side
  $("spec").open = false; $("lightBox").open = false;
}

window.addEventListener("resize", resize);
canvas.addEventListener("webglcontextlost", e => { e.preventDefault(); hold = true; say("The graphics were reset. Reload the page."); });
canvas.addEventListener("webglcontextrestored", () => {      // a phone takes the graphics away from a page in the background: load it afresh, but never in a loop
  let last = 0;
  try { last = +sessionStorage.getItem("pfReset") || 0; sessionStorage.setItem("pfReset", String(Date.now())); } catch (e) { return; }
  if (Date.now() - last > 60000) location.reload();
});
// The last word on what is on show: nothing when all of it is there.
let short = false;             // some loads of the loading page are missing
function verdict() { say(current && current.lost ? "Some parts did not load. Reload the page to try again." : short ? "Some loads did not load. Reload the page to try again." : "", true); }
// What the loading page (planner.js) asks of the viewer.
let loads = 0;
const View = {
  onShow: null,
  treeOf,
  shown: () => current && current.f.id,
  hide(path, yes) { if (yes) off.add(path); else off.delete(path); if (current) current.dirty = true; wake(); },
  ghost(yes) { ghost = yes; wake(); },
  // The pixels covered at the left and at the bottom of the window, less those at the top.
  // A view chosen by its button is framed again in what is left.
  aside(left, bottom) {
    const a = left / Math.max(window.innerWidth, 1), l = bottom / Math.max(window.innerHeight, 1);
    if (a === aside && l === lift) return;
    aside = a; lift = l;
    if (current && chosen()) setCam(chosen(), true);
    wake();
  },
  look(at, eye) {
    const d = V.sub(eye, at), r = V.len(d);
    cam.goal = { yaw: Math.atan2(d[0], -d[2]), pitch: Math.asin(d[1] / r), dist: r, at: at.slice() };
    clampCam(cam.goal);
    shortWay();
    pressed("cam", "");
    wake();
  },
  short(yes) { if (yes === short) return; short = yes; if (!coming) verdict(); },
  // list: [{ id, at: [x, y, z], out }], out: not to be drawn. The old load stays until the whole new one is here.
  // Returns how many of its meshes did not come, or null when another load was asked for meanwhile.
  async stow(list) {
    const n = ++loads;
    if (!list.length) { if (cargo) release(cargo); cargo = null; wake(); return 0; }
    const all = await Promise.all(list.map(l => treeOf(l.id)));
    if (n !== loads) return null;
    const nodes = [], cuts = {};
    list.forEach((l, i) => {
      const r = "L" + i;
      nodes.push({ path: r, parent: "", mesh: "", b: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: l.at, vis: true });
      for (const k of all[i].nodes) {
        nodes.push({ path: r + "/" + k.path, parent: k.parent ? r + "/" + k.parent : r, mesh: k.mesh, b: k.b, o: k.o, vis: k.vis && !l.out, load: i });
        if (k.path === "Model") cuts[k.mesh] = [all[i].box[2], all[i].box[2] + all[i].box[5]];
      }
    });
    const c = assemble(nodes, k => cuts[k.mesh] || null);
    c.n = n;
    let bad = 0;
    await c.all.catch(e => { bad++; console.error(e); });
    if (n !== loads) { release(c); return null; }
    if (cargo) release(cargo);
    cargo = c;
    wake();
    return bad + c.lost;
  },
  leaveOut(test) { if (cargo) { for (const k of cargo.nodes) if (k.load !== undefined) k.vis = !test(k.load); cargo.dirty = true; wake(); } },
};
// The page's small picture of its first model stands in the view until that model is drawn, or for good if it cannot be.
let stillPic = null;
function hangStill() {
  if (!SITE) return;
  stillPic = new Image();
  stillPic.className = "still"; stillPic.alt = "";
  stillPic.src = ROOT + "thumbs/" + location.pathname.replace(/\/(index\.html)?$/, "").split("/").pop() + ".png";
  canvas.after(stillPic);
}
let bare = true;               // nothing drawn yet: the canvas, which would be black, is not shown
canvas.classList.add("bare");
function unveil() {
  bare = false;
  canvas.classList.remove("bare");
  if (stillPic) stillPic.remove();
  stillPic = null;
}
if (!gl) {
  // No WebGL 2: the page's data and a still picture of the model.
  say("This browser or device cannot show the 3D view: WebGL 2 is missing or switched off. A current Chrome, Edge, Firefox or Safari shows it.");
  statusEl.classList.add("flat");
  hangStill();
  show(FITS[0].id);
}
if (gl) {
  setup();
  resize();
  // "#takao" in the address opens that model.
  const asked = () => FITS.find(f => "#" + f.id === location.hash);
  const first = asked() || FITS[0];
  if (first === FITS[0]) hangStill();
  show(first.id);
  window.addEventListener("hashchange", () => { const f = asked(); if (f && f.id !== wanted) show(f.id); });
  requestAnimationFrame(tick);
}
// How much of the picture the model fills: its left, right, bottom and top as parts of the width and height, and the part
// of the pixels it covers. Drawn small and read back: for tests, and to frame a picture.
function extent(dry) {
  const w = 240, h = Math.max(1, Math.round(240 * H / W)), f = gl.createFramebuffer(), t = tex2D(gl.RGBA8, w, h, gl.NEAREST), rb = gl.createRenderbuffer(), p = use("pick");
  for (const q of scene()) if (q.dirty) placeParts(q);
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
  gl.viewport(0, 0, w, h);
  gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
  gl.clearColor(1, 1, 1, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(p.u.uM, false, matrices().vp);
  gl.uniform1f(p.u.uDry, dry ? 1 : 0);
  drawAll(p, scene(), "all");
  gl.uniform1f(p.u.uDry, 0);
  const d = new Uint8Array(w * h * 4), o = { x0: 1, x1: 0, y0: 1, y1: 0, cover: 0 };
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) if (d[i] < 255) { o.cover++; o.x0 = Math.min(o.x0, x / w); o.x1 = Math.max(o.x1, (x + 1) / w); o.y0 = Math.min(o.y0, y / h); o.y1 = Math.max(o.y1, (y + 1) / h); }
  o.cover /= w * h;
  gl.deleteFramebuffer(f); gl.deleteTexture(t); gl.deleteRenderbuffer(rb);
  return o;
}
// For shoot.py: set the camera and the light, draw one picture.
window.PFV = {
  state, cam, show, setCam, busy: () => coming, error: () => gl && gl.getError(), extent,
  facts: () => current && { id: current.f.id, parts: current.got, of: current.want, lost: current.lost, cargo: cargo ? cargo.groups.reduce((a, g) => a + (g.shown || 0), 0) : 0,
    tris: scene().reduce((a, m) => a + m.groups.reduce((b, g) => b + g.mesh.ni / 3 * (g.shown || 0), 0), 0), box: current.f.box, quality, scaleDown },
  shot(o) {
    hold = true;
    for (const k of ["sunUp", "sunFrom", "water", "worn"]) if (k in o) state[k] = o[k];
    if ("clock" in o) seaClock = o.clock;
    if ("quality" in o) quality = o.quality;
    if ("plain" in o) plain = o.plain;
    light = null;
    if (o.view) setCam(o.view, true);
    for (const k of ["yaw", "pitch", "dist", "at"]) if (k in o) cam[k] = cam.goal[k] = o[k];
    if (current) { clampCam(cam); clampCam(cam.goal); render(); }
  },
  nudge(x, y, k) {             // moves the picture by parts of its width and height, and the eye k times as far away
    const [a, b] = basis(cam), s = cam.dist * 2 * Math.tan(fov / 2);
    cam.at = V.add(cam.at, V.add(V.mul(a, x * s * W / H), V.mul(b, y * s)));
    cam.dist *= k;
    cam.goal.at = cam.at.slice(); cam.goal.dist = cam.dist;
  },
  play() { hold = false; },
};
