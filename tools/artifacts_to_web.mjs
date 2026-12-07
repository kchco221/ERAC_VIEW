// Artifact families (one IFC per Revit family) → one small web file with a simplified mesh per artifact type.
//   node tools/artifacts_to_web.mjs model/artifacts.glb.gz ERAC_토기_항아리.ifc ERAC_석재_불상.ifc …
// Each mesh keeps the family's real size (metres), origin at the bottom centre, Y up.
// Dense meshes are reduced by vertex clustering to about TARGET triangles so a phone can draw hundreds of them.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as WebIFC from 'web-ifc';

const [outFile, ...inputs] = process.argv.slice(2);
if (!outFile || !inputs.length) { console.error('usage: node tools/artifacts_to_web.mjs <out.glb.gz> <family.ifc>…'); process.exit(1); }
const TARGET = 3000;

const api = new WebIFC.IfcAPI();
await api.Init();

function readMesh(file) {
  const model = api.OpenModel(new Uint8Array(fs.readFileSync(file)), { COORDINATE_TO_ORIGIN: false });
  const pos = [], idx = [];
  api.StreamAllMeshes(model, (mesh) => {
    const geoms = mesh.geometries;
    for (let i = 0; i < geoms.size(); i++) {
      const pg = geoms.get(i);
      const g = api.GetGeometry(model, pg.geometryExpressID);
      const v = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
      const ix = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
      const m = pg.flatTransformation, base = pos.length / 3;
      for (let k = 0; k < v.length; k += 6) {
        const x = v[k], y = v[k + 1], z = v[k + 2];
        pos.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      for (const t of ix) idx.push(t + base);
      g.delete();
    }
  });
  api.CloseModel(model);
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}

// vertex clustering: snap vertices to a grid, merge, drop collapsed triangles; shrink the cell until under TARGET
function simplify({ pos, idx }) {
  if (idx.length / 3 <= TARGET) return { pos, idx };
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let j = 0; j < 3; j++) { mn[j] = Math.min(mn[j], pos[i + j]); mx[j] = Math.max(mx[j], pos[i + j]); }
  const span = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
  let best = null;
  for (let cells = 64; cells >= 8; cells = Math.floor(cells * 0.85)) {
    const cell = span / cells, map = new Map(), sum = [], cnt = [], remap = new Uint32Array(pos.length / 3);
    for (let i = 0; i < pos.length / 3; i++) {
      const k = [0, 1, 2].map((j) => Math.floor((pos[i * 3 + j] - mn[j]) / cell)).join(',');
      let id = map.get(k);
      if (id === undefined) { id = cnt.length; map.set(k, id); sum.push(0, 0, 0); cnt.push(0); }
      sum[id * 3] += pos[i * 3]; sum[id * 3 + 1] += pos[i * 3 + 1]; sum[id * 3 + 2] += pos[i * 3 + 2]; cnt[id]++;
      remap[i] = id;
    }
    const seen = new Set(), out = [];
    for (let t = 0; t < idx.length; t += 3) {
      const a = remap[idx[t]], b = remap[idx[t + 1]], c = remap[idx[t + 2]];
      if (a === b || b === c || a === c) continue;
      const key = [a, b, c].sort((x, y) => x - y).join(',');
      if (seen.has(key)) continue;
      seen.add(key); out.push(a, b, c);
    }
    const p = new Float32Array(cnt.length * 3);
    for (let i = 0; i < cnt.length; i++) for (let j = 0; j < 3; j++) p[i * 3 + j] = sum[i * 3 + j] / cnt[i];
    best = { pos: p, idx: Uint32Array.from(out) };
    if (out.length / 3 <= TARGET) break;
  }
  return best;
}

// IFC families are Z-up with the origin at the bottom centre; the viewer is Y-up (web-ifc already returns Y-up)
function normalise({ pos, idx }) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let j = 0; j < 3; j++) { mn[j] = Math.min(mn[j], pos[i + j]); mx[j] = Math.max(mx[j], pos[i + j]); }
  const c = [(mn[0] + mx[0]) / 2, mn[1], (mn[2] + mx[2]) / 2];
  for (let i = 0; i < pos.length; i += 3) for (let j = 0; j < 3; j++) pos[i + j] -= c[j];
  return { pos, idx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]] };
}

const gl = { asset: { version: '2.0', generator: 'ERAC_VIEW artifacts_to_web' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [] };
const bin = []; let binLen = 0;
function view(typed, target) {
  const pad = (4 - (binLen % 4)) % 4;
  if (pad) { bin.push(Buffer.alloc(pad)); binLen += pad; }
  const b = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  gl.bufferViews.push({ buffer: 0, byteOffset: binLen, byteLength: b.length, target });
  bin.push(b); binLen += b.length;
  return gl.bufferViews.length - 1;
}
for (const file of inputs) {
  const name = path.basename(file, '.ifc').replace(/^ERAC_/, '');
  const raw = readMesh(file);
  const m = normalise(simplify(raw));
  gl.accessors.push({ bufferView: view(m.pos, 34962), componentType: 5126, count: m.pos.length / 3, type: 'VEC3',
    min: [-m.size[0] / 2, 0, -m.size[2] / 2], max: [m.size[0] / 2, m.size[1], m.size[2] / 2] });
  gl.accessors.push({ bufferView: view(m.idx, 34963), componentType: 5125, count: m.idx.length, type: 'SCALAR' });
  gl.meshes.push({ primitives: [{ attributes: { POSITION: gl.accessors.length - 2 }, indices: gl.accessors.length - 1 }] });
  gl.nodes.push({ name, mesh: gl.meshes.length - 1, extras: { type: name, size: m.size.map((x) => +x.toFixed(3)) } });
  gl.scenes[0].nodes.push(gl.nodes.length - 1);
  console.log(name, raw.idx.length / 3, '→', m.idx.length / 3, 'triangles, size', m.size.map((x) => x.toFixed(3)).join(' × '), 'm');
}
const binBuf = Buffer.concat([...bin, Buffer.alloc((4 - (binLen % 4)) % 4)]);
gl.buffers.push({ byteLength: binBuf.length });
let json = Buffer.from(JSON.stringify(gl));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const head = Buffer.alloc(12);
head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + binBuf.length, 8);
const chunk = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
fs.writeFileSync(outFile, zlib.gzipSync(Buffer.concat([head, chunk(json.length, 0x4e4f534a), json, chunk(binBuf.length, 0x004e4942), binBuf]), { level: 9 }));
console.log('wrote', outFile, (fs.statSync(outFile).size / 1024).toFixed(0), 'KB');
