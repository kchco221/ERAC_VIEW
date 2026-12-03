// IFC → phone-friendly 3D model for the web viewer.
//   architecture: node tools/ifc_to_web.mjs 01_ERAC_BA.ifc model
//   structure:    node tools/ifc_to_web.mjs 02_ERAC_BS.ifc model --name structure --align model/spaces.json
// Writes <outDir>/<name>.glb.gz (geometry merged per storey + colour, one node per IfcSpace)
// and, for the architecture model, <outDir>/spaces.json (room number, name, storey, floor area, coordinate shift).
// --align reuses the architecture model's coordinate shift and storey heights so both models line up.
// Needs: npm i web-ifc@0.0.81   (same geometry engine the browser viewer used before)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as WebIFC from 'web-ifc';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : null; };
const NAME = opt('--name') || 'building';
const alignPath = opt('--align');
const ALIGN = alignPath ? JSON.parse(fs.readFileSync(alignPath, 'utf8')) : null;
const [input, outDir = 'model'] = args;
if (!input) { console.error('usage: node tools/ifc_to_web.mjs <input.ifc> [outDir]'); process.exit(1); }
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

const decode = (s) => (typeof s !== 'string' ? s ?? '' : s.replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, h) => h.match(/.{4}/g).map((x) => String.fromCharCode(parseInt(x, 16))).join('')));
const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);
function* ids(vec) { for (let i = 0; i < vec.size(); i++) yield vec.get(i); }

const api = new WebIFC.IfcAPI();
await api.Init();
const model = api.OpenModel(new Uint8Array(fs.readFileSync(input)), { COORDINATE_TO_ORIGIN: false });
log('opened', path.basename(input));

// storeys and which storey each IfcSpace belongs to
const storeys = [];
for (const id of ids(api.GetLineIDsWithType(model, WebIFC.IFCBUILDINGSTOREY))) {
  const s = api.GetLine(model, id);
  storeys.push({ id, name: decode(val(s.Name)), elev: Number(val(s.Elevation)) || 0 });
}
storeys.sort((a, b) => a.elev - b.elev);
const storeyIdx = new Map(storeys.map((s, i) => [s.id, i]));
const spaceStorey = new Map();
for (const id of ids(api.GetLineIDsWithType(model, WebIFC.IFCRELAGGREGATES))) {
  const r = api.GetLine(model, id);
  const p = val(r.RelatingObject);
  if (!storeyIdx.has(p)) continue;
  for (const e of r.RelatedObjects || []) spaceStorey.set(val(e), storeyIdx.get(p));
}
for (const id of ids(api.GetLineIDsWithType(model, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE))) {
  const r = api.GetLine(model, id);
  const p = val(r.RelatingStructure);
  if (!storeyIdx.has(p)) continue;
  for (const e of r.RelatedElements || []) if (!spaceStorey.has(val(e))) spaceStorey.set(val(e), storeyIdx.get(p));
}

// collect triangles
const SPACE = WebIFC.IFCSPACE;
const buckets = new Map(); // `${storey}|${rgba}` -> {pos:[], nor:[], idx:[], color}
const spaces = [];
const pieces = []; // non-space pieces, storey decided later from height
const seen = new Set();
// common origin: taken from the architecture model (or this model's first placed element), rounded to 1 m
let SHIFT = ALIGN?.shift || null;
function autoShift(mesh) {
  const pg = mesh.geometries.get(0);
  const m = pg.flatTransformation;
  SHIFT = [Math.round(m[12]), Math.round(m[13]), Math.round(m[14])];
}
const MAX_TRIS = 4000;
const boxed = { count: 0, tris: 0 };
const boxedIds = new Set();
const BOX_COLOR = { x: 0.82, y: 0.71, z: 0.55, w: 1 };
function boxOf(parts) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) for (let j = 0; j < 3; j++) { mn[j] = Math.min(mn[j], p.pos[i + j]); mx[j] = Math.max(mx[j], p.pos[i + j]); }
  const pos = [], nor = [], idx = [];
  const faces = [[0, -1], [0, 1], [1, -1], [1, 1], [2, -1], [2, 1]];
  for (const [ax, sg] of faces) {
    const u = (ax + 1) % 3, v = (ax + 2) % 3, base = pos.length / 3;
    for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const q = [0, 0, 0];
      q[ax] = sg < 0 ? mn[ax] : mx[ax]; q[u] = a ? mx[u] : mn[u]; q[v] = b ? mx[v] : mn[v];
      pos.push(...q); const n = [0, 0, 0]; n[ax] = sg; nor.push(...n);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint32Array(idx), color: BOX_COLOR };
}
function take(mesh) {
  const eid = mesh.expressID;
  if (seen.has(eid)) return;
  if (!SHIFT) autoShift(mesh);
  seen.add(eid);
  const type = api.GetLineType(model, eid);
  const geoms = mesh.geometries;
  const parts = [];
  for (let i = 0; i < geoms.size(); i++) {
    const pg = geoms.get(i);
    const g = api.GetGeometry(model, pg.geometryExpressID);
    const v = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
    const ix = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
    const m = pg.flatTransformation;
    const n = v.length / 6;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      const x = v[k * 6], y = v[k * 6 + 1], z = v[k * 6 + 2];
      // shift in double precision before storing as float32 (shared site coordinates can be large)
      pos[k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12] - SHIFT[0];
      pos[k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13] - SHIFT[1];
      pos[k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14] - SHIFT[2];
      const a = v[k * 6 + 3], b = v[k * 6 + 4], c = v[k * 6 + 5];
      let nx = m[0] * a + m[4] * b + m[8] * c, ny = m[1] * a + m[5] * b + m[9] * c, nz = m[2] * a + m[6] * b + m[10] * c;
      const l = Math.hypot(nx, ny, nz) || 1;
      nor[k * 3] = nx / l; nor[k * 3 + 1] = ny / l; nor[k * 3 + 2] = nz / l;
    }
    parts.push({ pos, nor, idx: new Uint32Array(ix), color: pg.color });
    g.delete();
  }
  // very dense objects (scanned bones, skulls…) become a simple box at the same place: a phone can't draw millions of triangles
  const triCount = parts.reduce((t, p) => t + p.idx.length / 3, 0);
  if (type !== SPACE && triCount > MAX_TRIS) { boxed.count++; boxed.tris += triCount; parts.splice(0, parts.length, boxOf(parts)); boxedIds.add(eid); }
  if (type === SPACE) {
    const line = api.GetLine(model, eid);
    spaces.push({ eid, num: decode(val(line.Name)), name: decode(val(line.LongName)) || decode(val(line.Name)), storey: spaceStorey.get(eid), parts });
  } else {
    pieces.push({ eid, type, parts });
  }
}
api.StreamAllMeshes(model, take);
api.StreamAllMeshesWithTypes(model, [SPACE], take);
log('meshes', pieces.length, 'elements,', spaces.length, 'spaces;', boxed.count, 'dense objects shown as boxes (', boxed.tris, 'triangles saved)');

// storey floor heights in model coordinates, from the rooms on each storey
const bboxY = (parts) => { let lo = Infinity, hi = -Infinity; for (const p of parts) for (let k = 1; k < p.pos.length; k += 3) { lo = Math.min(lo, p.pos[k]); hi = Math.max(hi, p.pos[k]); } return [lo, hi]; };
const floorY = storeys.map(() => []);
for (const s of spaces) if (s.storey != null) floorY[s.storey].push(bboxY(s.parts)[0]);
const offs = [];
const scaleGuess = storeys.length > 1 && Math.abs(storeys.at(-1).elev - storeys[0].elev) > 500 ? 0.001 : 1; // mm or m
storeys.forEach((s, i) => { if (floorY[i].length) offs.push(Math.min(...floorY[i]) - s.elev * scaleGuess); });
offs.sort((a, b) => a - b);
const off = offs.length ? offs[Math.floor(offs.length / 2)] : 0;
storeys.forEach((s, i) => { s.y = floorY[i].length ? Math.min(...floorY[i]) : s.elev * scaleGuess + off; });
// structure model has no rooms: take the floor heights from the architecture model (same levels, by order)
if (ALIGN?.storeys?.length === storeys.length) storeys.forEach((s, i) => { s.y = ALIGN.storeys[i].y; });
const storeyAt = (y) => { let k = 0; storeys.forEach((s, i) => { if (y >= s.y - 0.25) k = i; }); return k; };

// merge element triangles per storey + colour (an element goes to the storey its centre height falls in)
const key = (c) => [c.x, c.y, c.z, c.w].map((x) => Math.round(x * 50) / 50).join(',');
let tris = 0;
for (const pc of pieces) {
  const [lo, hi] = bboxY(pc.parts);
  // a slab belongs to the storey whose floor it carries (its top surface), not the storey below it
  const flat = pc.type === WebIFC.IFCSLAB || pc.type === WebIFC.IFCROOF;
  const st = storeyAt(flat ? hi + 0.3 : (lo + hi) / 2 - 0.05); // structural slab tops sit a little below the finished floor level
  // ceilings and anything hung above head height (skylight panels, upper façade pieces) are hidden when one floor is shown from above; dense objects (now boxes) get their own mesh
  const kind = ALIGN ? api.GetNameFromTypeCode(pc.type).replace(/^ifc/i, '').replace(/flight$/i, '').toLowerCase() : (pc.type === WebIFC.IFCCOVERING && (lo + hi) / 2 > storeys[st].y + 1.2) || lo > storeys[st].y + 2.2 ? 'ceiling' : boxedIds.has(pc.eid) ? 'box' : 'element';
  for (const p of pc.parts) {
    const k = `${st}|${kind}|${key(p.color)}`;
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { st, kind, color: p.color, pos: [], nor: [], idx: [], n: 0 }));
    b.pos.push(p.pos); b.nor.push(p.nor);
    b.idx.push(p.idx.map((i) => i + b.n));
    b.n += p.pos.length / 3;
    tris += p.idx.length / 3;
  }
}
if (process.env.DEBUG) {
  const by = new Map();
  for (const pc of pieces) { const line = api.GetLine(model, pc.eid); const k = api.GetNameFromTypeCode(pc.type) + ' ' + (decode(val(line.ObjectType)) || decode(val(line.Name)) || '').split(':').slice(0, 2).join(':'); const t = pc.parts.reduce((a, p) => a + p.idx.length / 3, 0); const o = by.get(k) || [0, 0]; o[0] += t; o[1]++; by.set(k, o); }
  [...by].sort((a, b) => b[1][0] - a[1][0]).slice(0, 25).forEach(([k, [t, n]]) => console.log(t, n, k));
}
log('element triangles', tris, 'in', buckets.size, 'merged meshes');

// floor area of a room = summed area of its downward-facing triangles
function floorArea(parts) {
  let sum = 0;
  for (const p of parts) for (let i = 0; i < p.idx.length; i += 3) {
    const a = p.idx[i] * 3, b = p.idx[i + 1] * 3, c = p.idx[i + 2] * 3, P = p.pos;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l > 0 && ny / l < -0.9) sum += l / 2;
  }
  return sum;
}

// ---------- write GLB ----------
const bin = [];
let binLen = 0;
const gl = { asset: { version: '2.0', generator: 'ERAC_VIEW ifc_to_web' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [] };
function addView(typed, target) {
  const pad = (4 - (binLen % 4)) % 4;
  if (pad) { bin.push(Buffer.alloc(pad)); binLen += pad; }
  const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  gl.bufferViews.push({ buffer: 0, byteOffset: binLen, byteLength: buf.length, target });
  bin.push(buf); binLen += buf.length;
  return gl.bufferViews.length - 1;
}
function addAccessor(typed, type, compType, minmax) {
  const view = addView(typed, compType === 5125 ? 34963 : 34962);
  const comps = type === 'VEC3' ? 3 : 1;
  const acc = { bufferView: view, componentType: compType, count: typed.length / comps, type };
  if (minmax) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < typed.length; i += 3) for (let j = 0; j < 3; j++) { mn[j] = Math.min(mn[j], typed[i + j]); mx[j] = Math.max(mx[j], typed[i + j]); }
    acc.min = mn; acc.max = mx;
  }
  gl.accessors.push(acc);
  return gl.accessors.length - 1;
}
const matCache = new Map();
function material(c) {
  const k = key(c);
  if (matCache.has(k)) return matCache.get(k);
  const m = { pbrMetallicRoughness: { baseColorFactor: [c.x, c.y, c.z, c.w], metallicFactor: 0, roughnessFactor: 0.9 }, doubleSided: true };
  if (c.w < 0.99) m.alphaMode = 'BLEND';
  gl.materials.push(m);
  matCache.set(k, gl.materials.length - 1);
  return gl.materials.length - 1;
}
const cat = (arrs, T) => { const n = arrs.reduce((t, a) => t + a.length, 0); const out = new T(n); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
function addMesh(name, pos, nor, idx, mat, extras) {
  gl.meshes.push({ primitives: [{ attributes: { POSITION: addAccessor(pos, 'VEC3', 5126, true), NORMAL: addAccessor(nor, 'VEC3', 5126) }, indices: addAccessor(idx, 'SCALAR', 5125), material: mat }] });
  gl.nodes.push({ name, mesh: gl.meshes.length - 1, ...(extras ? { extras } : {}) });
  return gl.nodes.length - 1;
}
const storeyNodes = storeys.map((s, i) => { gl.nodes.push({ name: `storey:${i}`, extras: { storey: i, name: s.name, y: +s.y.toFixed(2) }, children: [] }); return gl.nodes.length - 1; });
gl.scenes[0].nodes.push(...storeyNodes);
for (const b of buckets.values()) {
  const n = addMesh(b.kind, cat(b.pos, Float32Array), cat(b.nor, Float32Array), cat(b.idx, Uint32Array), material(b.color), { kind: b.kind });
  gl.nodes[storeyNodes[b.st]].children.push(n);
}
const spaceMat = material({ x: 0.1, y: 0.37, z: 0.76, w: 0.3 });
const spaceList = [];
for (const s of spaces) {
  let n = 0;
  const pos = [], nor = [], idx = [];
  for (const p of s.parts) { pos.push(p.pos); nor.push(p.nor); idx.push(p.idx.map((i) => i + n)); n += p.pos.length / 3; }
  const st = s.storey ?? storeyAt(bboxY(s.parts)[0] + 0.1);
  const area = floorArea(s.parts);
  const node = addMesh(`space:${s.num}`, cat(pos, Float32Array), cat(nor, Float32Array), cat(idx, Uint32Array), spaceMat, { space: true, num: s.num, name: s.name, area: +area.toFixed(2) });
  gl.nodes[storeyNodes[st]].children.push(node);
  spaceList.push({ num: s.num, name: s.name, storey: storeys[st].name, area: +area.toFixed(1) });
}
const binBuf = Buffer.concat(bin);
gl.buffers.push({ byteLength: binBuf.length });
let json = Buffer.from(JSON.stringify(gl));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const binPadded = Buffer.concat([binBuf, Buffer.alloc((4 - (binBuf.length % 4)) % 4)]);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + binPadded.length, 8);
const chunk = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
fs.mkdirSync(outDir, { recursive: true });
// gzip ourselves: the browser unzips with DecompressionStream, so it does not depend on how the host serves .glb
const glb = Buffer.concat([header, chunk(json.length, 0x4e4f534a), json, chunk(binPadded.length, 0x004e4942), binPadded]);
fs.writeFileSync(path.join(outDir, `${NAME}.glb.gz`), zlib.gzipSync(glb, { level: 9 }));
spaceList.sort((a, b) => a.num.localeCompare(b.num));
if (!ALIGN) fs.writeFileSync(path.join(outDir, 'spaces.json'), JSON.stringify({ source: path.basename(input), shift: SHIFT, storeys: storeys.map((s) => ({ name: s.name, y: +s.y.toFixed(2) })), spaces: spaceList }, null, 1));
log('wrote', path.join(outDir, `${NAME}.glb.gz`), (fs.statSync(path.join(outDir, `${NAME}.glb.gz`)).size / 1e6).toFixed(1), 'MB (', (glb.length / 1e6).toFixed(1), 'MB unzipped )');
api.CloseModel(model);
