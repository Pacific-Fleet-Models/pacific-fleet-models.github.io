// The loading planner and the dry dock pictures of the landing ships' page, on top of viewer.js.
// The kinds of load, the ships' decks and the packing are the game's own: cargo.js holds cargo.json, and Cargo.pack is
// FPFCargoLayout::Pack from PFCargo.cpp line for line. Model space as the game's kit: metres, X across (+ starboard),
// Z along (bow at -Z), Y up.
"use strict";
document.querySelector(".bar").insertAdjacentHTML("beforeend", `<div class="seg" role="group" aria-label="Pictures"><button id="dockOpen" aria-haspopup="dialog">Dry dock</button></div>`);
document.getElementById("status").insertAdjacentHTML("afterend", `<aside class="load" id="load" hidden aria-label="Loading">
  <header>
    <h2><span id="ldTitle">Loading</span><small id="ldBlurb"></small></h2>
    <button id="ldToggle" aria-expanded="false" aria-controls="ldBody">Load ▴</button>
  </header>
  <div class="ld-body" id="ldBody">
    <h3>Ready loads</h3>
    <div class="seg" id="ldPresets" role="group" aria-label="Ready loads"></div>
    <h3>Landing order</h3>
    <ol id="ldLines"></ol>
    <p id="ldEmpty" hidden>Nothing aboard.</p>
    <div class="ld-add">
      <label class="sr" for="ldAdd" hidden>Add a load</label>
      <select id="ldAdd"></select>
      <button id="ldClear">Empty</button>
    </div>
    <p>The first line lands first. Loads go in from the bow, row by row, as the game stows them.</p>
    <h3>Stowage</h3>
    <dl id="ldStow"></dl>
    <div id="ldLeftBox" hidden>
      <h3>Left on the pier</h3>
      <ul id="ldLeft"></ul>
    </div>
    <p id="ldTroops"></p>
    <h3>View</h3>
    <div class="seg" role="group" aria-label="Loading view">
      <button id="ldLook">Look in the hold</button>
      <button id="ldDeck" aria-pressed="false">Hide main deck (H)</button>
      <button id="ldSee" aria-pressed="false">See-through hull</button>
    </div>
    <p id="ldBusy" hidden>Stowing the models…</p>
  </div>
</aside>
<dialog class="dock" id="dock" aria-labelledby="dockTitle">
  <div class="dock-in">
    <header>
      <h2 id="dockTitle">Dry dock</h2>
      <button id="dockClose">Close (Esc)</button>
    </header>
    <figure><img id="dockImg" alt=""></figure>
    <figcaption id="dockCap"></figcaption>
  </div>
</dialog>`);

// The dry dock: a still of the ship on show, in the graving dock at Pearl Harbor, rendered in the game.
(() => {
  const dlg = document.getElementById("dock"), img = document.getElementById("dockImg");
  document.getElementById("dockOpen").onclick = () => {
    const now = document.querySelector('#fits [aria-pressed="true"]'), f = FITS.find(x => now && x.id === now.dataset.fit) || FITS[0];
    img.src = "img/dock_" + f.id + ".jpg";
    img.alt = f.note + " in the graving dock";
    document.getElementById("dockTitle").textContent = f.label + " in dry dock";
    document.getElementById("dockCap").textContent = f.note + ", in the graving dock at Pearl Harbor Navy Yard. Rendered in the game's dry dock screen.";
    dlg.showModal();
  };
  document.getElementById("dockClose").onclick = () => dlg.close();
  dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
})();

const Cargo = (() => {
  const loadsById = {};
  for (const l of CARGO.loads) loadsById[l.id] = l;
  const shipsByModel = {};
  for (const s of CARGO.ships) shipsByModel[s.model] = s;
  const supplyT = t => (t.men || 0) > 0 ? 0 : (t.cargo_t !== undefined && t.cargo_t >= 0 ? t.cargo_t : t.weight_t);

  function deckSpec(ship, which) {
    const d = (which === "T" ? ship.tank_deck : ship.main_deck) || {};
    return {
      name: d.name || "", floorY: d.floor_y || 0, headroom: d.headroom_m || 0, profile: d.floor_profile || [],
      z0: d.z0 || 0, z1: d.z1 || 0, halfW: d.half_width_m || 4, maxWidth: d.max_width_m || 0, maxEach: d.max_each_t || 0,
      maxT: d.max_t || 0, unloadExtra: d.unload_extra_h || 0, only: d.only || [],
      keepOut: (d.keep_out || []).map(k => ({ z0: k.z0, z1: k.z1, halfW: k.half_width_m, maxH: k.max_h || 0, withUpper: !!k.with_upper })),
    };
  }
  const used = d => d.z1 > d.z0 + 0.1;
  const takes = (d, t) => d.only.length === 0 || d.only.includes(t.id) || d.only.includes(t.group);
  function floorAt(d, z) {
    const p = d.profile;
    if (!p.length) return d.floorY;
    if (z <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) {
      if (z <= p[i][0]) return p[i][0] - p[i - 1][0] < 1e-6 ? p[i][1] : p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (z - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
    }
    return p[p.length - 1][1];
  }
  const floorUnder = (d, za, zb) => Math.max(floorAt(d, za), floorAt(d, zb));

  // FDeckPacker
  class Packer {
    constructor(d, ship, which) {
      this.d = d; this.ship = ship; this.which = which;
      this.rowZ = d.z0; this.rowLen = 0; this.rowX = -d.halfW; this.rowLine = -1; this.rowOpen = false;
      this.area = 0; this.h = 0; this.upper = false; this.gaps = []; this.inRow = [];
    }
    blocks(k) { if (k.withUpper && !this.upper) return false; return k.maxH <= 0 || this.h > k.maxH; }
    clearOf(x, w, z, l) {
      for (let pass = 0; pass < 4; pass++) {
        let moved = false;
        for (const k of this.d.keepOut) {
          if (!this.blocks(k)) continue;
          if (z + l <= k.z0 || z >= k.z1) continue;
          if (x + w <= -k.halfW || x >= k.halfW) continue;
          x = k.halfW + this.ship.gap_across_m; moved = true;
        }
        if (!moved) break;
      }
      return { ok: x + w <= this.d.halfW + 1e-6, x };
    }
    pastFull(z, l) {
      for (let pass = 0; pass < 4; pass++) {
        let moved = false;
        for (const k of this.d.keepOut) {
          if (k.halfW < this.d.halfW - 0.01 || !this.blocks(k)) continue;
          if (z + l <= k.z0 || z >= k.z1) continue;
          z = k.z1 + this.ship.gap_along_m; moved = true;
        }
        if (!moved) break;
      }
      return z;
    }
    place(line, l, w, h) {
      this.h = h;
      const d = this.d;
      if (w > 2 * d.halfW + 1e-6) return null;
      const sameRow = this.rowOpen && (line === this.rowLine || Math.abs(l - this.rowLen) < 1.6);
      if (sameRow) {
        const c = this.clearOf(this.rowX, w, this.rowZ, l);
        if (c.ok && this.rowZ + l <= d.z1 + 1e-6) return this.commit(line, l, w, c.x, this.rowZ);
      }
      if (this.rowOpen && l <= this.rowLen + 1e-6) {
        const c = this.clearOf(this.rowX, w, this.rowZ, l);
        if (c.ok && this.pastFull(this.rowZ, l) === this.rowZ) return this.commit(line, l, w, c.x, this.rowZ);
      }
      const b = this.backfill(line, l, w);
      if (b) return b;
      this.closeRow();
      let z = this.rowOpen ? this.rowZ + this.rowLen + this.ship.gap_along_m : this.rowZ;
      for (let tries = 0; tries < 64; tries++) {
        z = this.pastFull(z, l);
        if (z + l > d.z1 + 1e-6) return null;
        const c = this.clearOf(-d.halfW, w, z, l);
        if (c.ok) {
          this.rowZ = z; this.rowLen = 0; this.rowOpen = true;
          return this.commit(line, l, w, c.x, z);
        }
        z += 1;
      }
      return null;
    }
    closeRow() {
      if (!this.rowOpen) return;
      const d = this.d, s = this.ship;
      if (this.rowX < d.halfW - 0.5) this.gaps.push({ x0: this.rowX, x1: d.halfW, z0: this.rowZ, z1: this.rowZ + this.rowLen });
      for (const r of this.inRow) {
        if (r.l < this.rowLen - 1) this.gaps.push({ x0: r.x, x1: r.x + r.w + s.gap_across_m, z0: this.rowZ + r.l + s.gap_along_m, z1: this.rowZ + this.rowLen });
      }
      this.inRow = [];
    }
    backfill(line, l, w) {
      const s = this.ship;
      for (let g = 0; g < this.gaps.length; g++) {
        const gap = this.gaps[g];
        if (gap.z1 - gap.z0 < l - 1e-6 || gap.x1 - gap.x0 < w - 1e-6) continue;
        const c = this.clearOf(gap.x0, w, gap.z0, l);
        if (!c.ok || c.x + w > gap.x1 + 1e-6 || this.pastFull(gap.z0, l) !== gap.z0) continue;
        const x = c.x;
        this.gaps.splice(g, 1);
        if (gap.x1 - (x + w + s.gap_across_m) > 0.5) this.gaps.splice(g, 0, { x0: x + w + s.gap_across_m, x1: gap.x1, z0: gap.z0, z1: gap.z1 });
        if (gap.z1 - (gap.z0 + l + s.gap_along_m) > 0.5) this.gaps.push({ x0: x, x1: x + w + s.gap_across_m, z0: gap.z0 + l + s.gap_along_m, z1: gap.z1 });
        this.gaps.sort((a, b) => a.z0 - b.z0);
        const keep = [this.rowX, this.rowLen, this.rowLine];
        const out = this.commit(line, l, w, x, gap.z0, false);
        [this.rowX, this.rowLen, this.rowLine] = keep;
        return out;
      }
      return null;
    }
    commit(line, l, w, x, z, inRow = true) {
      if (inRow) this.inRow.push({ x, w, l });
      this.rowX = x + w + this.ship.gap_across_m;
      this.rowLen = Math.max(this.rowLen, l);
      this.rowLine = line;
      this.area += l * w;
      return { deck: this.which, x: x + w / 2, z: z + l / 2, y: floorUnder(this.d, z, z + l), length: l, width: w };
    }
  }

  // FPFCargoLayout::Pack
  function pack(ship, lines) {
    const out = { slots: [], left: [], men: 0, menOnDeck: 0, tons: 0, tonsOf: { T: 0, M: 0 }, usedOf: { T: 0, M: 0 }, unloadH: 0, vehicles: 0, supplyT: 0 };
    const decks = { T: deckSpec(ship, "T"), M: deckSpec(ship, "M") };
    const packers = { T: new Packer(decks.T, ship, "T"), M: new Packer(decks.M, ship, "M") };
    const offers = id => !ship.loads || ship.loads.length === 0 || ship.loads.includes(id);
    let upper = !ship.upper_removable;
    for (const ln of lines) {
      const t = loadsById[ln.id];
      upper = upper || (t && ln.count > 0 && !(t.men > 0) && ln.deck === "M" && offers(t.id) && takes(decks.M, t));
    }
    packers.T.upper = packers.M.upper = upper;
    const hasMain = used(decks.M);
    let berthsLeft = ship.berths || 0;
    lines.forEach((ln, lineI) => {
      const t = loadsById[ln.id];
      if (!t || ln.count <= 0) { if (ln.count > 0) out.left.push({ line: lineI, id: ln.id, count: ln.count, why: "not a kind of load" }); return; }
      if (!offers(t.id)) { out.left.push({ line: lineI, id: ln.id, count: ln.count, why: "not carried in an " + ship.short }); return; }
      let leftN = 0, why = "";
      for (let i = 0; i < ln.count; i++) {
        const men = t.men || 0;
        if (men > 0 && berthsLeft >= men) { berthsLeft -= men; out.men += men; out.tons += t.weight_t; out.unloadH += t.unload_h || 0; continue; }
        const deck = men > 0 ? (hasMain ? "M" : "T") : ln.deck;
        const d = decks[deck];
        const allowed = used(d) && (men > 0 || ((deck === "T" ? t.tank_deck !== false : t.main_deck !== false) && takes(d, t)));
        if (!allowed) {
          leftN++;
          why = used(d) ? "not carried on the " + d.name : "an " + ship.short + " has no " + (deck === "T" ? "lower deck" : "upper deck");
          continue;
        }
        if (d.headroom > 0 && t.height_m > d.headroom) { leftN++; why = "too tall for the " + d.name + " (" + d.headroom.toFixed(1) + " m headroom)"; continue; }
        if (d.maxWidth > 0 && t.width_m > d.maxWidth) { leftN++; why = "too wide for the way onto the " + d.name; continue; }
        if (d.maxEach > 0 && t.weight_t > d.maxEach) { leftN++; why = "too heavy for the elevator to the " + d.name + " (" + d.maxEach.toFixed(0) + " t)"; continue; }
        if (d.maxT > 0 && out.tonsOf[deck] + t.weight_t > d.maxT + 1e-6) { leftN++; why = "the " + d.name + " is loaded to its limit (" + d.maxT.toFixed(0) + " t)"; continue; }
        const slot = packers[deck].place(lineI, t.length_m, t.width_m, t.height_m);
        if (!slot) { leftN++; why = "no room left on the " + d.name; continue; }
        slot.id = t.id; slot.line = lineI; slot.index = i;
        out.slots.push(slot);
        out.men += men;
        if (men > 0) out.menOnDeck += men;
        out.tons += t.weight_t;
        out.supplyT += supplyT(t);
        out.tonsOf[deck] += t.weight_t;
        out.unloadH += (t.unload_h || 0) + d.unloadExtra;
        if (t.group === "vehicle") out.vehicles++;
      }
      if (leftN > 0) out.left.push({ line: lineI, id: ln.id, count: leftN, why });
    });
    for (const k of ["T", "M"]) {
      const d = decks[k];
      out.usedOf[k] = packers[k].area / Math.max((d.z1 - d.z0) * 2 * d.halfW, 1);
    }
    if (out.slots.length > 0) out.unloadH += ship.unload_base_h || 0;
    out.upper = upper;
    return out;
  }

  // "m4a2_sherman:T:6,jeep:M:4"
  function fromText(text) {
    const lines = [];
    for (const part of (text || "").split(",")) {
      const [id, deck, n] = part.split(":");
      if (id && n) lines.push({ id, deck: deck === "M" ? "M" : "T", count: parseInt(n, 10) || 0 });
    }
    return lines;
  }
  const toText = lines => lines.map(l => l.id + ":" + l.deck + ":" + l.count).join(",");

  return { loadsById, shipsByModel, pack, fromText, toText, deckSpec, used };
})();

// --- The page side: the panel, and the loads drawn in the hull ---------------------------------------------------
const Planner = (() => {
  const panel = document.getElementById("load");
  const els = id => document.getElementById(id);
  let shipId = null, ship = null, lines = [], layout = null, drawn = [], stowN = 0;
  let deckOff = false, seeThrough = false;
  const fmt = (n, d = 0) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

  // The LSD's superdeck is left ashore for loads in the well that stand taller than it, such as an LCT with her mast up.
  function unshipped() {
    if (!ship || !ship.upper_removable || !layout || layout.upper || layout.slots.some(s => s.deck === "M")) return false;
    const over = Cargo.deckSpec(ship, "T").keepOut.filter(k => k.withUpper);
    return layout.slots.some(s => over.some(k => Cargo.loadsById[s.id].height_m > k.maxH));
  }

  function applyView() {
    // The game hides the LST's weather deck (and the LSD's superdeck) to show the deck below.
    View.hide("WeatherDeck", deckOff || unshipped());
    View.ghost(seeThrough);
    View.leaveOut(i => deckOff && drawn[i] === "M");
    els("ldDeck").setAttribute("aria-pressed", String(deckOff));
    els("ldSee").setAttribute("aria-pressed", String(seeThrough));
    const M = ship && Cargo.deckSpec(ship, "M");
    els("ldDeck").hidden = !(M && Cargo.used(M));
    if (M) els("ldDeck").textContent = "Hide " + M.name + " (H)";
  }

  async function drawLoads() {
    const n = ++stowN, slots = layout.slots;
    els("ldBusy").hidden = slots.length === 0;
    const list = [], decks = [];
    let lost = 0;                // what does not come is left out and said, the rest is drawn
    await Promise.all(slots.map(async s => {
      const t = Cargo.loadsById[s.id], add = (id, at) => { list.push({ id, at, out: deckOff && s.deck === "M" }); decks.push(s.deck); };
      try {
        const m = await View.treeOf(t.model);
        add(t.model, [s.x, s.y - m.box[1], s.z]);
        for (const r of t.riders || []) { const q = await View.treeOf(r.model); add(r.model, [s.x + r.x, s.y + r.y - q.box[1], s.z + r.z]); }
      } catch (e) { lost++; console.error(e); }
    }));
    if (n !== stowN) return;
    try {
      const gone = await View.stow(list);
      if (gone === null) return;
      lost += gone;
      drawn = decks;
      applyView();
    } catch (e) { lost++; console.error(e); }
    View.short(lost > 0);
    if (n === stowN) els("ldBusy").hidden = true;
  }

  function render() {
    layout = Cargo.pack(ship, lines);
    // Landing order.
    const list = els("ldLines");
    list.textContent = "";
    lines.forEach((ln, i) => {
      const t = Cargo.loadsById[ln.id];
      const placed = layout.slots.filter(s => s.line === i).length;
      const men = t.men > 0;
      const row = document.createElement("li");
      const left = layout.left.find(l => l.line === i);
      row.innerHTML = `<span class="ln-n">${i + 1}</span>
        <span class="ln-name"><b></b><small></small></span>
        <span class="ln-ctl">
          <button data-a="minus" aria-label="One fewer">−</button><output></output><button data-a="plus" aria-label="One more">+</button>
          <button data-a="deck" class="ln-deck"></button>
          <button data-a="up" aria-label="Land earlier">▲</button><button data-a="down" aria-label="Land later">▼</button>
          <button data-a="del" aria-label="Remove">✕</button>
        </span>`;
      row.querySelector("b").textContent = t.name;
      row.querySelector("small").textContent = (men ? t.men * ln.count + " men" : fmt(t.weight_t * ln.count, 1) + " t") + (left ? " · " + left.count + " left: " + left.why : "");
      if (left) row.classList.add("short");
      row.querySelector("output").textContent = ln.count;
      const db = row.querySelector(".ln-deck");
      db.textContent = men ? "berths" : Cargo.deckSpec(ship, ln.deck).name.replace(" deck", "") + " deck";
      db.title = men ? "Men go to the troop berths first, then stand on the upper deck" : "Which deck: click to move it";
      db.disabled = men || !Cargo.used(Cargo.deckSpec(ship, "M"));
      row.querySelector('[data-a="up"]').disabled = i === 0;
      row.querySelector('[data-a="down"]').disabled = i === lines.length - 1;
      row.onclick = e => {
        const a = e.target.dataset && e.target.dataset.a;
        if (!a) return;
        if (a === "plus") ln.count++;
        else if (a === "minus") ln.count = Math.max(1, ln.count - 1);
        else if (a === "deck") ln.deck = ln.deck === "T" ? "M" : "T";
        else if (a === "up" && i > 0) [lines[i - 1], lines[i]] = [lines[i], lines[i - 1]];
        else if (a === "down" && i < lines.length - 1) [lines[i + 1], lines[i]] = [lines[i], lines[i + 1]];
        else if (a === "del") lines.splice(i, 1);
        changed();
      };
      list.appendChild(row);
    });
    els("ldEmpty").hidden = lines.length > 0;
    // Stowage.
    const T = Cargo.deckSpec(ship, "T"), M = Cargo.deckSpec(ship, "M");
    const rows = [];
    rows.push(["Aboard", fmt(layout.tons, 0) + " t of " + fmt(ship.ocean_t) + " t at sea", layout.tons > ship.ocean_t + 0.01 ? "bad" : ""]);
    if (ship.beaching_t > 0) {
      rows.push(["Beaching", layout.tons <= ship.beaching_t + 0.01 ? "can beach (under " + fmt(ship.beaching_t) + " t)" : "too deep to beach (over " + fmt(ship.beaching_t) + " t)", layout.tons <= ship.beaching_t + 0.01 ? "" : "warn"]);
    } else {
      rows.push(["Landing", "floods her well, craft float out", ""]);
    }
    rows.push([cap(T.name), fmt(layout.tonsOf.T, 0) + " t of " + fmt(T.maxT) + " t, floor " + Math.round(layout.usedOf.T * 100) + "%", ""]);
    if (Cargo.used(M) && (layout.upper || !ship.upper_removable)) rows.push([cap(M.name), fmt(layout.tonsOf.M, 0) + " t of " + fmt(M.maxT) + " t, floor " + Math.round(layout.usedOf.M * 100) + "%", ""]);
    rows.push(["Troops", layout.men ? (layout.men - layout.menOnDeck) + " in berths, " + layout.menOnDeck + " on deck" : "none", ""]);
    rows.push(["Vehicles", String(layout.vehicles), ""]);
    rows.push(["Supply", fmt(layout.supplyT, 1) + " t", ""]);
    rows.push(["To land it", "about " + layout.unloadH.toFixed(1) + " hours", ""]);
    const dl = els("ldStow");
    dl.textContent = "";
    for (const [k, v, tone] of rows) {
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = v; if (tone) dd.className = tone;
      dl.append(dt, dd);
    }
    const lp = els("ldLeft");
    lp.textContent = "";
    for (const l of layout.left) {
      const li = document.createElement("li");
      li.textContent = l.count + " " + Cargo.loadsById[l.id].name + ": " + l.why;
      lp.appendChild(li);
    }
    els("ldLeftBox").hidden = layout.left.length === 0;
    // Presets.
    for (const b of els("ldPresets").querySelectorAll("button")) b.setAttribute("aria-pressed", String(Cargo.toText(lines) === b.dataset.text));
    drawLoads();
  }
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

  function changed() {
    render();
  }

  function fillPicker() {
    const sel = els("ldAdd");
    sel.textContent = "";
    const o0 = document.createElement("option"); o0.value = ""; o0.textContent = "Add a load…"; sel.appendChild(o0);
    const groups = {};
    for (const t of CARGO.loads) {
      if (ship.loads && ship.loads.length && !ship.loads.includes(t.id)) continue;
      (groups[t.group] = groups[t.group] || []).push(t);
    }
    const names = { troops: "Troops", vehicle: "Vehicles", stores: "Stores", aircraft: "Aircraft", craft: "Landing craft" };
    for (const g in groups) {
      const og = document.createElement("optgroup"); og.label = names[g] || g;
      for (const t of groups[g]) {
        const o = document.createElement("option"); o.value = t.id;
        o.textContent = t.name + " · " + t.length_m + " × " + t.width_m + " m, " + t.weight_t + " t";
        og.appendChild(o);
      }
      sel.appendChild(og);
    }
  }

  els("ldAdd").onchange = e => {
    const id = e.target.value;
    if (!id) return;
    const t = Cargo.loadsById[id];
    const M = Cargo.deckSpec(ship, "M");
    // Where the game would put it: the lower deck if it can go there, else the upper.
    const deck = t.men > 0 ? "M" : (t.tank_deck !== false && (!Cargo.deckSpec(ship, "T").only.length || Cargo.deckSpec(ship, "T").only.includes(t.id) || Cargo.deckSpec(ship, "T").only.includes(t.group))) || !Cargo.used(M) ? "T" : "M";
    const have = lines.find(l => l.id === id && l.deck === deck);
    if (have) have.count++; else lines.push({ id, deck, count: 1 });
    e.target.value = "";
    changed();
  };
  els("ldClear").onclick = () => { lines = []; changed(); };
  els("ldDeck").onclick = () => { deckOff = !deckOff; applyView(); };
  els("ldSee").onclick = () => { seeThrough = !seeThrough; applyView(); };
  // A close look down into the deck, from the port quarter: the main deck lifted off if she has one.
  els("ldLook").onclick = () => {
    const T = Cargo.deckSpec(ship, "T");
    const mid = (T.z0 + T.z1) / 2, len = T.z1 - T.z0;
    if (Cargo.used(Cargo.deckSpec(ship, "M")) && !deckOff) { deckOff = true; applyView(); }
    View.look([0, T.floorY, mid], [-len * 0.56, len * 0.92, mid + len * 0.87]);
  };
  window.addEventListener("keydown", e => {
    if (panel.hidden || e.target.closest("select, input, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "h" || e.key === "H") { deckOff = !deckOff; applyView(); }
  });
  els("ldToggle").onclick = () => {
    const open = panel.classList.toggle("open");
    document.body.classList.toggle("load-open", open);
    els("ldToggle").setAttribute("aria-expanded", String(open));
    els("ldToggle").textContent = open ? "Hide ▾" : "Load ▴";
  };

  function open(id) {
    const s = Cargo.shipsByModel[id];
    if (id === shipId) return;
    stowN++;
    drawn = [];
    View.stow([]);
    View.short(false);
    shipId = id; ship = s || null;
    // A ship that carries nothing is drawn whole.
    if (s) applyView(); else { View.hide("WeatherDeck", false); View.ghost(false); }
    panel.hidden = !s;
    document.body.classList.toggle("loading-on", !!s);
    if (!s) return;
    els("ldTitle").textContent = s.short + " loading";
    els("ldBlurb").textContent = s.blurb;
    els("ldTroops").textContent = s.troops_note || "";
    const pre = els("ldPresets");
    pre.textContent = "";
    for (const [name, text] of s.presets || []) {
      const b = document.createElement("button"); b.textContent = name; b.dataset.text = text; b.setAttribute("aria-pressed", "false");
      b.onclick = () => { lines = Cargo.fromText(text); changed(); };
      pre.appendChild(b);
    }
    fillPicker();
    lines = Cargo.fromText(((s.presets || [])[0] || [])[1]);
    render();
  }

  return { open };
})();

if (gl) { View.onShow = Planner.open; if (View.shown()) Planner.open(View.shown()); }
// The bar wraps on a narrow window: the loading panel stays below it.
const room = () => {
  document.documentElement.style.setProperty("--bar-h", (document.querySelector(".bar").offsetHeight - 10) + "px");
  // The ship stands in the middle of what the panel leaves free.
  const p = document.getElementById("load"), r = p.getBoundingClientRect();
  const beside = !p.hidden && r.width < window.innerWidth * 0.6, open = !p.hidden && !beside && p.classList.contains("open");
  View.aside(beside ? r.right : 0, open ? window.innerHeight - r.top - document.querySelector(".bar").offsetHeight : 0);
};
if (window.ResizeObserver) { const o = new ResizeObserver(room); o.observe(document.querySelector(".bar")); o.observe(document.getElementById("load")); }
window.addEventListener("resize", room);
room();
