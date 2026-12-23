// Turns one of the site's meshes (meshes/<name>.glb.gz) into the vertex table viewer.js draws. It runs as a worker, so the
// page stays quick while a carrier of a million corners comes in, and inside the page where a worker cannot start.
// 16 bytes a corner, as decodeMesh in viewer.js makes them: place (3 x 16 bits), shut-in light, edge wear, normal
// (octahedral, 2 x 16), curvature, paint slot. The page puts the slot in: it keeps the list of paints.
"use strict";
const GLB = (() => {
  const HB = 256;                                                       // stations in the waterline outline
  const RUST = "PF_paint_4D3629", STREAKS = new Set([RUST, "PF_paint_262E38"]);      // ShipDetails.RUST and GRIME
  const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const family = name => { const k = (/^PF_([a-z]+)_/.exec(name) || [0, "paint"])[1]; return k === "hull" ? 0 : k === "glass" ? 2 : 1; };

  async function bytes(url, say, high) {
    for (let go = 0; ; go++) {                                          // a line that drops is tried again twice
      try {
        const r = await fetch(url, { priority: high ? "high" : "low" });
        if (!r.ok) throw new Error(url + ": " + r.status);
        const all = +r.headers.get("Content-Length") || 0;
        if (!say || !all || !r.body) return new Uint8Array(await r.arrayBuffer());
        const rd = r.body.getReader(), parts = [];
        let n = 0, told = 0;
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          parts.push(value); n += value.length;
          if (n - told > all / 25) { told = n; say(Math.min(n / all, 1)); }
        }
        const b = new Uint8Array(n);
        n = 0;
        for (const p of parts) { b.set(p, n); n += p.length; }
        return b;
      } catch (e) {
        if (go > 1 || /: 404$/.test(e.message)) throw e;
        await new Promise(f => setTimeout(f, 400 * (go + 1)));
      }
    }
  }
  async function gunzip(b) {
    if (b[0] !== 0x1f || b[1] !== 0x8b) return b.buffer.byteLength === b.length ? b.buffer : b.slice().buffer;
    return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }

  // The parts of a .glb: name of the paint, its colour, places in the file's own steps, normals, light and wear, triangles.
  function read(raw) {
    const dv = new DataView(raw), jl = dv.getUint32(12, true), j = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 20, jl))), bin = 28 + jl;
    const get = i => {
      const a = j.accessors[i], v = j.bufferViews[a.bufferView], T = TYPES[a.componentType], w = WIDTH[a.type];
      const step = (v.byteStride || w * T.BYTES_PER_ELEMENT) / T.BYTES_PER_ELEMENT, at = bin + (v.byteOffset || 0) + (a.byteOffset || 0);
      const n = a.count ? (a.count - 1) * step + w : 0;
      const d = at % T.BYTES_PER_ELEMENT ? new T(raw.slice(at, at + n * T.BYTES_PER_ELEMENT)) : new T(raw, at, n);
      return { d, step, w, n: a.count, type: a.componentType };
    };
    const node = (j.nodes || []).find(n => n.mesh !== undefined) || {}, t = node.translation || [0, 0, 0], s = node.scale || [1, 1, 1];
    const prims = [];
    for (const m of j.meshes) for (const p of m.primitives) {
      const at = p.attributes, mat = (j.materials || [])[p.material] || { name: "PF_paint_808080" };
      prims.push({ name: mat.name, color: ((mat.pbrMetallicRoughness || {}).baseColorFactor || [0.5, 0.5, 0.5]).slice(0, 3), P: get(at.POSITION), N: get(at.NORMAL),
        C: at.COLOR_0 === undefined ? null : get(at.COLOR_0), K: at.TEXCOORD_0 === undefined ? null : get(at.TEXCOORD_0), I: get(p.indices).d });
    }
    return { prims: prims.filter(p => p.I.length), t, s };
  }

  // The triangles without the strips ShipDetails.streak lays on a hull's side for rust and grime: the paint shader draws
  // those stains. no_streaks in viewer_gen.py is the same sum. The boxes of the strips left out go on the end of gone.
  function noStreaks(p, X, base, gone) {
    const n = p.P.n, ids = new Int32Array(n), at = new Map(), up = [];
    const root = a => { while (up[a] !== a) { up[a] = up[up[a]]; a = up[a]; } return a; };
    for (let i = 0; i < n; i++) {
      const o = (base + i) * 3, k = (Math.round(X[o] * 300) + 5e4) + (Math.round(X[o + 1] * 300) + 5e4) * 131072 + (Math.round(X[o + 2] * 300) + 5e4) * 17179869184;
      let v = at.get(k);
      if (v === undefined) { v = up.length; at.set(k, v); up.push(v); }
      ids[i] = v;
    }
    const I = p.I;
    for (let t = 0; t < I.length; t += 3) { const a = root(ids[I[t]]), b = root(ids[I[t + 1]]), c = root(ids[I[t + 2]]); up[b] = a; up[c] = a; }
    const box = new Map();
    for (let i = 0; i < n; i++) {
      const o = (base + i) * 3, x = Math.abs(X[o]), y = X[o + 1], z = X[o + 2], r = root(ids[i]), b = box.get(r);
      if (!b) box.set(r, [x, x, y, y, z, z]);
      else { if (x < b[0]) b[0] = x; if (x > b[1]) b[1] = x; if (y < b[2]) b[2] = y; if (y > b[3]) b[3] = y; if (z < b[4]) b[4] = z; if (z > b[5]) b[5] = z; }
    }
    const drop = new Set();
    for (const [r, b] of box) { const h = b[3] - b[2], w = b[5] - b[4]; if (h > 0.35 && w < 0.65 && w < 0.5 * h && b[1] - b[0] < 0.05 + 0.75 * h && b[0] > 0.3) { drop.add(r); gone.push(b); } }
    if (!drop.size) return I;
    const out = new Uint32Array(I.length);
    let k = 0;
    for (let t = 0; t < I.length; t += 3) if (!drop.has(root(ids[I[t]]))) { out[k++] = I[t]; out[k++] = I[t + 1]; out[k++] = I[t + 2]; }
    return out.subarray(0, k);
  }

  // Where the anchors hang: the recipes lay a rust strip under each, three times as wide as those under the scuppers and on
  // both sides at the same place. [z, y] of the pipe's mouth, or null when the model does not say.
  function pipes(gone, z0, z1) {
    const at = gone.filter(b => b[5] - b[4] > 0.27 && b[4] < z0 + 0.14 * (z1 - z0)).sort((a, b) => b[5] - b[4] - a[5] + a[4]);
    const a = at.find(b => at.some(c => c !== b && Math.abs(c[4] - b[4]) < 0.05 && Math.abs(c[3] - b[3]) < 0.05));
    return a ? [(a[4] + a[5]) / 2, a[3] + 0.5] : null;
  }

  // At HB stations from z0 to z1: the hull's half breadth at the waterline and the height of its deck edge, metres.
  function outline(prims, X, z0, z1) {
    const hb = new Float32Array(HB), top = new Float32Array(HB), dz = (z1 - z0) / HB, cut = new Float64Array(4);
    const from = z => Math.max(0, Math.trunc((z - z0) / dz)), to = z => Math.min(HB - 1, Math.trunc((z - z0) / dz));
    for (const p of prims) {
      if (p.fam === 2) continue;
      const shell = p.fam === 0, I = p.I;
      for (let t = 0; t < I.length; t += 3) {
        const v = [(p.base + I[t]) * 3, (p.base + I[t + 1]) * 3, (p.base + I[t + 2]) * 3], y0 = X[v[0] + 1], y1 = X[v[1] + 1], y2 = X[v[2] + 1];
        if (shell && (y0 > 0.8 || y1 > 0.8 || y2 > 0.8)) {
          for (let e = 0; e < 3; e++) {
            let a = v[e], b = v[(e + 1) % 3];
            if (X[a + 2] > X[b + 2]) { const c = a; a = b; b = c; }
            const za = X[a + 2], zb = X[b + 2], ya = X[a + 1], yb = X[b + 1];
            for (let k = from(za), q = to(zb); k <= q; k++) {
              const m = Math.min(Math.max(z0 + (k + 0.5) * dz, za), zb), y = zb - za < 1e-6 ? Math.max(ya, yb) : ya + (yb - ya) * (m - za) / (zb - za);
              if (y > top[k]) top[k] = y;
            }
          }
        }
        const u0 = y0 > 0, u1 = y1 > 0, u2 = y2 > 0;
        if (u0 === u1 && u1 === u2) continue;
        let c = 0;
        for (let e = 0; e < 3; e++) {
          const a = v[e], b = v[(e + 1) % 3];
          if (X[a + 1] > 0 === X[b + 1] > 0) continue;
          const f = X[a + 1] / (X[a + 1] - X[b + 1]);
          cut[c++] = Math.abs(X[a] + (X[b] - X[a]) * f); cut[c++] = X[a + 2] + (X[b + 2] - X[a + 2]) * f;
        }
        const w = cut[1] > cut[3] ? 2 : 0, xa = cut[w], za = cut[w + 1], xb = cut[2 - w], zb = cut[3 - w];
        for (let k = from(za), q = to(zb); k <= q; k++) {
          const m = Math.min(Math.max(z0 + (k + 0.5) * dz, za), zb), x = zb - za < 1e-6 ? xa : xa + (xb - xa) * (m - za) / (zb - za);
          if (x > hb[k]) hb[k] = x;
        }
      }
    }
    return [hb, top];
  }

  // cut: [z0, z1] for the hull of a ship, which gets its outline worked out; null for everything else.
  function table(raw, cut) {
    const { prims, t, s } = read(raw);
    if (!prims.length) return null;
    for (const p of prims) p.fam = family(p.name);
    prims.sort((a, b) => a.fam - b.fam);
    let nv = 0;
    for (const p of prims) { p.base = nv; nv += p.P.n; }
    // Every corner's place in metres: for the sums below, and to find the box of a mesh that is not in whole steps.
    const X = new Float32Array(nv * 3), whole = prims[0].P.type === 5122;
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const p of prims) {
      const d = p.P.d, w = p.P.step, k = whole ? 1 / 32767 : 1;
      for (let i = 0, o = p.base * 3; i < p.P.n; i++) for (let a = 0; a < 3; a++, o++) { const x = t[a] + s[a] * d[i * w + a] * k; X[o] = x; if (x < lo[a]) lo[a] = x; if (x > hi[a]) hi[a] = x; }
    }
    const dim = [0, 1, 2].map(a => hi[a] - lo[a]);
    let from = lo, size = dim.map(v => Math.max(v, 1e-6));
    if (whole) { from = t.map((v, a) => v - s[a] * 32768 / 32767); size = s.map(v => v * 65535 / 32767); }
    const rust = [];
    let strips = 0;
    if (cut) for (const p of prims) if (STREAKS.has(p.name)) p.I = noStreaks(p, X, p.base, p.name === RUST ? rust : []);
    let ni = 0;
    for (const p of prims) ni += p.I.length;
    const vb = new ArrayBuffer(nv * 16), u16 = new Uint16Array(vb), u8 = new Uint8Array(vb), ix = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    const range = [[0, 0], [0, 0], [0, 0]], curv = new Float32Array(nv);
    let at = 0;
    for (const p of prims) {
      const n = p.P.n, b = p.base, d = p.P.d, w = p.P.step, N = p.N.d, nw = p.N.step, nk = p.N.type === 5120 ? 1 / 127 : p.N.type === 5122 ? 1 / 32767 : 1, C = p.C, I = p.I;
      for (let i = 0; i < n; i++) {
        const o = (b + i) * 8;
        if (whole) for (let a = 0; a < 3; a++) u16[o + a] = d[i * w + a] + 32768;
        else for (let a = 0; a < 3; a++) u16[o + a] = (X[(b + i) * 3 + a] - from[a]) / size[a] * 65535 + 0.5;
        let x = N[i * nw], y = N[i * nw + 1], z = N[i * nw + 2];
        const q = Math.abs(x) + Math.abs(y) + Math.abs(z);
        if (q < 1e-9) { x = z = 0; y = 1; } else { x /= q; y /= q; z /= q; }
        if (z < 0) { const h = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1); y = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1); x = h; }
        u16[o + 4] = (x * 0.5 + 0.5) * 65535 + 0.5; u16[o + 5] = (y * 0.5 + 0.5) * 65535 + 0.5;
        let ao = 255, wear = 255;
        if (C) { const k = C.type === 5126 ? 255 : 1, c = i * C.step; ao = C.d[c] * k + 0.5; if (C.w > 3) wear = C.d[c + 3] * k + 0.5; }
        u8[o * 2 + 6] = Math.min(ao, 255); u8[o * 2 + 7] = Math.min(wear, 255);
      }
      // How sharply the surface bends outwards, 1/m: the exporter's sum (pfkit/mesh.py, curvature), from the mesh itself.
      if (p.K) for (let i = 0; i < n; i++) curv[b + i] = p.K.d[i * p.K.step];
      else for (let k = 0; k < I.length; k += 3) for (let e = 0; e < 3; e++) {
        const a = I[k + e], c = I[k + (e + 1) % 3], pa = (b + a) * 3, pb = (b + c) * 3, dx = X[pb] - X[pa], dy = X[pb + 1] - X[pa + 1], dz = X[pb + 2] - X[pa + 2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 1e-10) continue;
        const v = ((N[c * nw] - N[a * nw]) * dx + (N[c * nw + 1] - N[a * nw + 1]) * dy + (N[c * nw + 2] - N[a * nw + 2]) * dz) * nk / d2;
        if (v > curv[b + a]) curv[b + a] = v;
        if (v > curv[b + c]) curv[b + c] = v;
      }
      for (let i = b; i < b + n; i++) u8[i * 16 + 12] = Math.sqrt(Math.min(Math.max(curv[i], 0), 200) / 200) * 255 + 0.5;
      for (let i = 0; i < I.length; i++) ix[at + i] = b + I[i];
      if (!range[p.fam][1]) range[p.fam][0] = at;
      range[p.fam][1] += I.length;
      at += I.length;
      const [r, g, bl] = p.color;
      if (cut && r > 2.2 * bl && r > 0.15 && r < 0.8 && g > 0.35 * r && p.fam === 1) {
        // Brass strips laid across the deck as geometry: long and thin, looking up. The shader then draws none of its own.
        for (let k = 0; k < I.length; k += 3) {
          const v = [I[k], I[k + 1], I[k + 2]];
          if (Math.min(...v.map(i => N[i * nw + 1])) * nk < 0.95) continue;
          const xs = v.map(i => X[(b + i) * 3]), zs = v.map(i => X[(b + i) * 3 + 2]);
          if (Math.max(...xs) - Math.min(...xs) > 2 && Math.max(...zs) - Math.min(...zs) < 0.12) strips++;
        }
      }
    }
    const out = { vb, ix, nv, ni, range, lo: from, size, dim, prims: prims.map(p => ({ m: p.name, c: p.color, nv: p.P.n })), strips: strips >= 12 };
    if (cut) { [out.hb, out.top] = outline(prims, X, cut[0], cut[1]); out.hawse = pipes(rust, cut[0], cut[1]); }
    return out;
  }
  async function load(url, cut, say, high) { return table(await gunzip(await bytes(url, say, high)), cut); }
  return { load, table };
})();

if (typeof document === "undefined") onmessage = async e => {
  const { n, url, cut, high } = e.data;
  try {
    const d = await GLB.load(url, cut, high ? part => postMessage({ n, part }) : null, high);
    postMessage({ n, d }, d ? [d.vb, d.ix.buffer] : []);
  } catch (err) { postMessage({ n, bad: String(err && err.message || err) }); }
};
