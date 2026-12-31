/* $PLAGUE creatures: every infected wallet grows an organism descended from the wallet that infected it.
 *
 * Bodies are drawn with LifeformFamilies from the open-source Quinelings project (Apache-2.0,
 * vendor/quinelings/). A creature's genome is the bounded parameter set that library turns into a body.
 * Genomes are fully deterministic and recomputable by anyone from public chain data:
 *   founder genome  = f(token mint)
 *   child genome    = parent genome + mutations seeded by hash(child address | parent address)
 */
(function (root) {
'use strict';
const F = root.LifeformFamilies;
const TAU = Math.PI * 2;
const MECHS = ['logarithmic-mantle', 'toroidal-weave', 'phyllotaxis-fan'];
const FAMILY = { 'logarithmic-mantle': 'Mantle', 'toroidal-weave': 'Torus', 'phyllotaxis-fan': 'Fan' };
const L = F ? F.LIMITS : null;

/* ---------- deterministic randomness ---------- */
function hash(str) { let h = 2166136261 >>> 0; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; return h >>> 0; }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/* ---------- names ---------- */
const ON = ['v', 'k', 'th', 'm', 'r', 's', 'n', 'z', 'l', 'dr', 'gr', 'sk', 'h', 'qu', 'x', 'b'];
const NU = ['a', 'e', 'i', 'o', 'u', 'ae', 'ia', 'ou', 'y'];
const CO = ['', 'n', 'x', 'th', 'l', 'r', 's', 'k', 'ss', 'm'];
function word(seed, syl) { const r = rng(seed); let w = ''; for (let i = 0; i < syl; i++) w += ON[Math.floor(r() * ON.length)] + NU[Math.floor(r() * NU.length)] + (i === syl - 1 ? CO[Math.floor(r() * CO.length)] : ''); return w[0].toUpperCase() + w.slice(1); }
function nameFor(address) { const h = hash('name|' + address); return word(h, 2 + (h % 2)); }

/* ---------- genomes ---------- */
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function freshGeometry(mech, seed) { return F.authorParams(mech, { depth: 3, fanout: 2, convergence: 1, effects: 1 }, seed); }

function founder(mint) {
  const seed = hash('founder|' + mint), r = rng(seed);
  const mech = MECHS[seed % 3];
  return { mech, strands: 3, geometry: freshGeometry(mech, seed), hue: 44, sat: 86, lit: 58, phase0: r() * TAU, gen: 0, mutations: [], lineageMutations: 0 };
}

function mutate(parent, address, parentAddress) {
  const r = rng(hash(address + '|' + parentAddress));
  const g = JSON.parse(JSON.stringify(parent.geometry));
  const muts = [];
  let mech = parent.mech, strands = parent.strands, hue = parent.hue, sat = parent.sat, lit = parent.lit;
  // rare: strain shift to another body family
  if (r() < 0.025) {
    const next = MECHS[(MECHS.indexOf(mech) + 1 + Math.floor(r() * 2)) % 3];
    const fresh = freshGeometry(next, hash('shift|' + address));
    if (next === 'toroidal-weave') delete g.material; else if (!g.material) g.material = fresh.material;
    mech = next; muts.push({ k: 'family', d: FAMILY[next] });
  }
  if (r() < 0.07) { const s = clamp(strands + (r() < 0.5 ? -1 : 1), 2, 5); if (s !== strands) { muts.push({ k: 'strands', d: (s > strands ? '+' : '') + (s - strands) }); strands = s; } }
  // continuous traits drift a little every generation
  for (const k of ['growth', 'spread', 'curl', 'asymmetry', 'twist']) { const [lo, hi] = L[k]; g[k] = clamp(g[k] + (r() - 0.5) * 2 * (hi - lo) * 0.07, lo, hi); }
  g.offset = ((g.offset + (r() - 0.5) * 0.7) % TAU + TAU) % TAU;
  // whole-number traits occasionally jump
  for (const k of ['frequency', 'lobes', 'whorls']) if (r() < 0.12) { const [lo, hi] = L[k]; const v = clamp(g[k] + (r() < 0.5 ? -1 : 1), lo, hi); if (v !== g[k]) { muts.push({ k, d: (v > g[k] ? '+' : '') + (v - g[k]) }); g[k] = v; } }
  if (g.material) { const m = g.material; m.focus = +clamp(m.focus + (r() - 0.5) * 0.3, 1, 4).toFixed(3); m.quiet = +clamp(m.quiet + (r() - 0.5) * 0.02, 0.02, 0.2).toFixed(3); m.gain = +clamp(m.gain + (r() - 0.5) * 0.06, 0.3, 0.9).toFixed(3); }
  // colour drifts within gold, with a rare pigment mutation (avoids the teal/purple used for vaccinated/pool)
  hue = clamp(hue + (r() - 0.5) * 7, 18, 62); sat = clamp(sat + (r() - 0.5) * 8, 55, 98); lit = clamp(lit + (r() - 0.5) * 6, 46, 70);
  if (r() < 0.018) { const opts = [0, 8, 24, 300, 320, 340, 90, 110]; hue = opts[Math.floor(r() * opts.length)]; muts.push({ k: 'pigment', d: 'new colour' }); }
  const geometry = F.clampGeometry(g);
  if (g.material && mech !== 'toroidal-weave') geometry.material = g.material;
  return { mech, strands, geometry, hue, sat, lit, phase0: r() * TAU, gen: parent.gen + 1, mutations: muts, lineageMutations: parent.lineageMutations + muts.length };
}

/* ---------- bodies ---------- */
const bodies = new WeakMap();
function body(genome) {
  let b = bodies.get(genome); if (b) return b;
  const nodes = Array.from({ length: genome.strands }, (_, i) => ({ id: 's' + i, inputs: [] }));
  const record = { mechanism: genome.mech, strands: genome.strands, geometry: genome.geometry, territories: nodes.map((n, i) => ({ node: n.id, component: i, u: [0, 1] })) };
  const compiled = F.compile(record, { nodes });
  // fixed framing from a few poses so the creature doesn't jump in size while it moves
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 4; i++) { const fr = F.frame(compiled, genome.phase0 + i * TAU / 4, { budget: 400, crests: false }); const p = fr.points; for (let j = 0; j < p.length; j += 4) { if (p[j + 3] < 0.02) continue; x0 = Math.min(x0, p[j]); x1 = Math.max(x1, p[j]); y0 = Math.min(y0, p[j + 1]); y1 = Math.max(y1, p[j + 1]); } }
  b = { compiled, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, span: Math.max(x1 - x0, y1 - y0, 0.1) };
  bodies.set(genome, b); return b;
}

function colors(genome, tint) {
  const h = tint === 'vax' ? 174 : genome.hue, s = tint === 'vax' ? 62 : genome.sat, l = genome.lit;
  return Array.from({ length: genome.strands }, (_, i) => `hsl(${(h + (i - (genome.strands - 1) / 2) * 7 + 360) % 360} ${s}% ${clamp(l + (i % 2 ? 8 : -4), 30, 80)}%)`);
}

/* Draws a creature centred at (x, y) fitting a square of `size` pixels. */
function draw(ctx, genome, x, y, size, phase, opts = {}) {
  const b = body(genome), budget = opts.budget || 900;
  const fr = F.frame(b.compiled, phase, { budget, crests: opts.ridges !== false });
  const pts = fr.points, own = fr.owners, scale = size * 0.86 / b.span, cols = colors(genome, opts.tint);
  const dot = Math.max(0.8, size / 150) * (opts.dot || 1);
  const prev = ctx.globalCompositeOperation; ctx.globalCompositeOperation = 'lighter';
  // batch dots into one path per (strand colour, alpha level): far fewer canvas state changes
  const LEVELS = 4, paths = Array.from({ length: cols.length * LEVELS }, () => new Path2D()), used = new Uint8Array(cols.length * LEVELS), h = dot / 2;
  for (let i = 0, j = 0; i < pts.length; i += 4, j++) {
    const a = pts[i + 3]; if (a < 0.01) continue;
    const lv = Math.min(LEVELS - 1, Math.floor(Math.min(0.9, a * 0.75) / 0.9 * LEVELS)), idx = (own[j] % cols.length) * LEVELS + lv;
    paths[idx].rect(x + (pts[i] - b.cx) * scale - h, y + (pts[i + 1] - b.cy) * scale - h, dot, dot); used[idx] = 1;
  }
  for (let idx = 0; idx < paths.length; idx++) {
    if (!used[idx]) continue;
    ctx.globalAlpha = ((idx % LEVELS) + 0.6) / LEVELS * 0.9 * (opts.alpha ?? 1);
    ctx.fillStyle = cols[Math.floor(idx / LEVELS)]; ctx.fill(paths[idx]);
  }
  if (opts.ridges !== false && fr.ridges) {
    ctx.lineWidth = Math.max(0.5, size / 260); ctx.lineCap = 'round';
    const rp = cols.map(() => new Path2D());
    for (const rd of fr.ridges) {
      const line = rd.line; if (line.length < 2) continue;
      const path = rp[(rd.owner ?? line[0].owner ?? 0) % cols.length];
      path.moveTo(x + (line[0].x - b.cx) * scale, y + (line[0].y - b.cy) * scale);
      for (let k = 1; k < line.length; k++) path.lineTo(x + (line[k].x - b.cx) * scale, y + (line[k].y - b.cy) * scale);
    }
    ctx.globalAlpha = 0.28 * (opts.alpha ?? 1);
    rp.forEach((path, i) => { ctx.strokeStyle = cols[i]; ctx.stroke(path); });
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = prev;
}

/* Cached still image of a creature, for drawing many on the map. */
const sprites = new Map();
function sprite(key, genome, px, tint) {
  const k = key + '|' + px + '|' + (tint || ''); let c = sprites.get(k); if (c) return c;
  c = document.createElement('canvas'); c.width = c.height = px;
  const g = c.getContext('2d');
  const halo = g.createRadialGradient(px / 2, px / 2, 0, px / 2, px / 2, px / 2);
  const hc = tint === 'vax' ? '63,214,198' : '238,192,54';
  halo.addColorStop(0, `rgba(${hc},.18)`); halo.addColorStop(1, `rgba(${hc},0)`);
  g.fillStyle = halo; g.fillRect(0, 0, px, px);
  draw(g, genome, px / 2, px / 2, px * 0.92, genome.phase0, { budget: px > 90 ? 1400 : 700, tint, ridges: px > 60 });
  if (sprites.size > 4000) sprites.delete(sprites.keys().next().value);
  sprites.set(k, c); return c;
}
function hasSprite(key, px, tint) { return sprites.has(key + '|' + px + '|' + (tint || '')); }

function traits(genome) {
  const g = genome.geometry;
  return [
    ['Family', FAMILY[genome.mech]], ['Strands', genome.strands], ['Lobes', g.lobes], ['Rhythm', g.frequency],
    ['Whorls', g.whorls], ['Curl', g.curl.toFixed(2)], ['Twist', g.twist.toFixed(2)], ['Growth', g.growth.toFixed(2)],
  ];
}

root.PlagueCreatures = { available: !!F, hash, founder, mutate, draw, sprite, hasSprite, traits, nameFor, family: (g) => FAMILY[g.mech] };
})(globalThis);
