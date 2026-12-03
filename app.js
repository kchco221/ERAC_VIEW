import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import * as WebIFC from './vendor/web-ifc-api.js';

const MODEL_URL = 'model/building.ifc';
const DATA_URL = 'data/rooms.json';
const STRUCT_URL = 'data/structure.json';

const $ = (id) => document.getElementById(id);
const setMsg = (t) => { $('loadMsg').textContent = t; };

// ---------- three.js scene ----------
const host = $('viewer');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(host.clientWidth, host.clientHeight);
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, host.clientWidth / host.clientHeight, 0.1, 2000);
scene.add(new THREE.HemisphereLight(0xffffff, 0xb8c2cc, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(30, 60, 20);
scene.add(sun);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;
controls.screenSpacePanning = true;

// On phones the info card covers the bottom of the screen: render the model higher up so the room stays visible.
function shiftView() {
  const w = host.clientWidth, h = host.clientHeight;
  const card = document.getElementById('card');
  const covered = card && !card.hidden && w < 820 ? card.offsetHeight : 0;
  if (covered) camera.setViewOffset(w, h, 0, Math.min(covered * 0.5, h * 0.22), w, h);
  else camera.clearViewOffset();
}
function resize() {
  shiftView();
  camera.aspect = host.clientWidth / host.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(host.clientWidth, host.clientHeight);
}
window.addEventListener('resize', resize);
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

// ---------- materials ----------
const M = {
  wallExt: new THREE.MeshLambertMaterial({ color: 0xc9d1da }),
  wallInt: new THREE.MeshLambertMaterial({ color: 0xe6eaef }),
  slab: new THREE.MeshLambertMaterial({ color: 0xf2efe8 }),
  roof: new THREE.MeshLambertMaterial({ color: 0xaeb8c3 }),
  other: new THREE.MeshLambertMaterial({ color: 0xd5dbe2 }),
};
const spaceIdle = () => new THREE.MeshBasicMaterial({ color: 0x1b5fc1, transparent: true, opacity: 0.05, depthWrite: false });

// IFC strings such as \X2\C77CBC18\X0\ -> Korean text
function decodeIfc(s) {
  if (typeof s !== 'string') return s ?? '';
  return s.replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, hex) =>
    hex.match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join(''));
}
const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

// ---------- state ----------
const storeys = [];             // {id, name, elevation, group}
const elementStorey = new Map(); // expressID -> storey id
const spaces = new Map();        // expressID -> {num, name, storeyId, mesh, edge}
let rooms = {};
let structure = null; // slab load-capacity results (Robot Structural Analysis)
let selected = null;
let heatOn = false;
let currentFloor = 'all';

// ---------- load ----------
async function load() {
  const ifc = new WebIFC.IfcAPI();
  ifc.SetWasmPath(new URL('./vendor/', location.href).href, true);
  await ifc.Init();

  setMsg('BIM 모델(IFC) 내려받는 중…');
  const [buf, data] = await Promise.all([
    fetch(MODEL_URL).then((r) => { if (!r.ok) throw new Error('IFC 파일을 찾을 수 없어요'); return r.arrayBuffer(); }),
    fetch(DATA_URL).then((r) => r.json()).catch(() => ({})),
    fetch(STRUCT_URL).then((r) => r.json()).then((j) => { structure = j; }).catch(() => {}),
  ]);
  rooms = data;

  setMsg('3D 형상 만드는 중…');
  const model = ifc.OpenModel(new Uint8Array(buf), { COORDINATE_TO_ORIGIN: true });

  // storeys
  for (const id of ids(ifc.GetLineIDsWithType(model, WebIFC.IFCBUILDINGSTOREY))) {
    const s = ifc.GetLine(model, id);
    storeys.push({ id, name: decodeIfc(val(s.Name)) || `층 ${storeys.length + 1}`, elevation: Number(val(s.Elevation)) || 0, group: new THREE.Group() });
  }
  storeys.sort((a, b) => a.elevation - b.elevation);
  const storeyIds = new Set(storeys.map((s) => s.id));

  // element -> storey (contained elements + aggregated spaces)
  for (const id of ids(ifc.GetLineIDsWithType(model, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE))) {
    const r = ifc.GetLine(model, id);
    const st = val(r.RelatingStructure);
    if (!storeyIds.has(st)) continue;
    for (const e of r.RelatedElements || []) elementStorey.set(val(e), st);
  }
  for (const id of ids(ifc.GetLineIDsWithType(model, WebIFC.IFCRELAGGREGATES))) {
    const r = ifc.GetLine(model, id);
    const parent = val(r.RelatingObject);
    if (!storeyIds.has(parent)) continue;
    for (const e of r.RelatedObjects || []) elementStorey.set(val(e), parent);
  }
  const root = new THREE.Group();
  for (const s of storeys) root.add(s.group);
  const loose = new THREE.Group();
  root.add(loose);
  scene.add(root);

  const spaceType = WebIFC.IFCSPACE;
  const seen = new Set();
  const addMesh = (mesh) => {
    const eid = mesh.expressID;
    if (seen.has(eid)) return;
    seen.add(eid);
    const type = ifc.GetLineType(model, eid);
    const geos = [];
    const pg = mesh.geometries;
    for (let i = 0; i < pg.size(); i++) {
      const p = pg.get(i);
      const g = ifc.GetGeometry(model, p.geometryExpressID);
      const v = ifc.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
      const idx = ifc.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
      const pos = new Float32Array(v.length / 2), nor = new Float32Array(v.length / 2);
      for (let k = 0, j = 0; k < v.length; k += 6, j += 3) {
        pos[j] = v[k]; pos[j + 1] = v[k + 1]; pos[j + 2] = v[k + 2];
        nor[j] = v[k + 3]; nor[j + 1] = v[k + 4]; nor[j + 2] = v[k + 5];
      }
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      bg.setIndex(new THREE.BufferAttribute(idx, 1));
      bg.applyMatrix4(new THREE.Matrix4().fromArray(p.flatTransformation));
      geos.push({ bg, color: p.color });
      g.delete();
    }
    const stId = elementStorey.get(eid);
    const parent = storeys.find((s) => s.id === stId)?.group || loose;
    for (const { bg, color } of geos) {
      let mat;
      if (type === spaceType) mat = spaceIdle();
      else if (type === WebIFC.IFCWALL || type === WebIFC.IFCWALLSTANDARDCASE) {
        const line = ifc.GetLine(model, eid);
        mat = /외벽|ext/i.test(decodeIfc(val(line.Name))) ? M.wallExt : M.wallInt;
      } else if (type === WebIFC.IFCSLAB) mat = M.slab;
      else if (type === WebIFC.IFCROOF) mat = M.roof;
      else if (type === WebIFC.IFCWINDOW) mat = new THREE.MeshLambertMaterial({ color: 0x9fb8d0, transparent: true, opacity: 0.6 });
      else mat = color && color.w < 1
        ? new THREE.MeshLambertMaterial({ color: new THREE.Color(color.x, color.y, color.z), transparent: true, opacity: color.w })
        : M.other;
      const obj = new THREE.Mesh(bg, mat);
      obj.userData.eid = eid;
      obj.userData.type = type;
      if (type === spaceType) {
        const line = ifc.GetLine(model, eid);
        const num = decodeIfc(val(line.Name));
        const name = decodeIfc(val(line.LongName)) || num;
        obj.renderOrder = 2;
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(bg), new THREE.LineBasicMaterial({ color: 0x1b5fc1 }));
        edge.visible = false;
        obj.add(edge);
        spaces.set(eid, { num, name, storeyId: stId, mesh: obj, edge });
        obj.add(makeLabel(num, name, bg));
      }
      parent.add(obj);
    }
  };
  ifc.StreamAllMeshes(model, addMesh);
  ifc.StreamAllMeshesWithTypes(model, [spaceType], addMesh);

  // IFC is Z-up in many exports; web-ifc already returns Y-up. Fit the camera.
  fitCamera(root);
  buildFloorButtons();
  ifc.CloseModel(model);

  $('loading').hidden = true;
  let seenGuide = false;
  try { seenGuide = localStorage.getItem('guideSeen') === '1'; } catch {}
  if (!seenGuide) $('guide').hidden = false;
}

// room-number tag floating just above each IfcSpace
function makeLabel(num, name, geo) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = '700 44px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
  ctx.font = font;
  const text = window.innerWidth < 820 ? num : `${num} ${name}`;
  c.width = Math.ceil(ctx.measureText(text).width) + 40; c.height = 72;
  ctx.font = font;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath(); ctx.roundRect(0, 0, c.width, c.height, 36); ctx.fill();
  ctx.fillStyle = '#1d2530'; ctx.textBaseline = 'middle'; ctx.fillText(text, 20, 38);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  geo.computeBoundingBox();
  const b = geo.boundingBox, ctr = b.getCenter(new THREE.Vector3());
  const h = 0.034; // fraction of screen height, same size at any zoom
  sp.scale.set(h * c.width / c.height, h, 1);
  sp.position.set(ctr.x, b.max.y + 0.3, ctr.z);
  sp.renderOrder = 10;
  sp.userData.label = true;
  return sp;
}

function* ids(vec) { for (let i = 0; i < vec.size(); i++) yield vec.get(i); }

function fitCamera(obj) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const r = size.length() / 2;
  const vHalf = (camera.fov * Math.PI) / 360;
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const dist = (r / Math.tan(Math.min(vHalf, hHalf))) * 1.12;
  camera.position.copy(center).add(new THREE.Vector3(1, 0.9, 1.15).normalize().multiplyScalar(dist));
  camera.near = dist / 100; camera.far = dist * 10; camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.minDistance = r * 0.3;
  controls.maxDistance = dist * 2.5;
  controls.update();
}

// ---------- floors ----------
function buildFloorButtons() {
  const nav = $('floors');
  const mk = (key, label) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.dataset.key = key;
    b.addEventListener('click', () => showFloor(key));
    nav.appendChild(b);
  };
  [...storeys].reverse().forEach((s) => mk(String(s.id), s.name));
  mk('all', '전체');
  showFloor('all');
}

function showFloor(key) {
  currentFloor = key;
  const idx = storeys.findIndex((s) => String(s.id) === key);
  storeys.forEach((s, i) => {
    s.group.visible = key === 'all' || i <= idx;
    // hide the slab/roof of the selected floor's ceiling: show only up to the chosen floor
    s.group.traverse((o) => {
      if (o.isSprite) { o.visible = key !== 'all'; return; }
      if (!o.isMesh) return;
      if (o.userData.type === WebIFC.IFCROOF) o.visible = key === 'all';
      if (key !== 'all' && i < idx && o.userData.type === WebIFC.IFCSPACE) o.visible = false;
      else if (o.userData.type === WebIFC.IFCSPACE) o.visible = true;
    });
  });
  document.querySelectorAll('#floors button').forEach((b) => b.classList.toggle('on', b.dataset.key === key));
  const s = storeys[idx];
  $('subtitle').textContent = s ? `${s.name} · ${heatOn ? '유물 보관량' : '실을 터치해 보세요'}` : 'BIM 기반 3D 건물 지도';
  if (selected && !isSpaceVisible(selected)) closeCard();
}

function isVisible(o) {
  while (o) { if (!o.visible) return false; o = o.parent; }
  return true;
}
const isSpaceVisible = (eid) => isVisible(spaces.get(eid)?.mesh);

// ---------- heatmap ----------
const heatColor = (t) => {
  const a = new THREE.Color(0xfff1c9), b = new THREE.Color(0xf4a259), c = new THREE.Color(0xc8442b);
  return t < 0.5 ? a.lerp(b, t / 0.5) : b.lerp(c, (t - 0.5) / 0.5);
};
function ratio(num) {
  const d = rooms[num];
  if (!d || !d.count) return null;
  return d.capacity ? Math.min(d.count / d.capacity, 1) : 1;
}
function paintSpaces() {
  for (const [eid, s] of spaces) {
    const m = s.mesh.material;
    const isSel = eid === selected;
    if (heatOn) {
      const r = ratio(s.num);
      const dim = selected && !isSel;
      if (r === null) { m.color.set(0xb8c2cc); m.opacity = isSel ? 0.55 : dim ? 0.2 : 0.35; }
      else { m.color.copy(heatColor(r)); m.opacity = isSel ? 1 : dim ? 0.4 : 0.8; }
    } else {
      m.color.set(0x1b5fc1);
      m.opacity = isSel ? 0.35 : 0.05;
    }
    s.edge.visible = isSel;
  }
}
$('heatBtn').addEventListener('click', () => {
  heatOn = !heatOn;
  $('heatBtn').setAttribute('aria-pressed', String(heatOn));
  $('heatLabel').textContent = heatOn ? '보관량 끄기' : '유물 보관량 보기';
  $('legend').hidden = !heatOn;
  if (heatOn && currentFloor === 'all' && storeys.length) showFloor(String(storeys[0].id));
  else showFloor(currentFloor);
  paintSpaces();
});

// ---------- picking ----------
const ray = new THREE.Raycaster();
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  const quick = performance.now() - down.t < 400;
  down = null;
  if (moved > 8 || !quick) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const p = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  ray.setFromCamera(p, camera);
  // first visible thing under the finger; a room only counts if nothing (roof, wall) is in front of it
  const hit = ray.intersectObjects(scene.children, true).find((h) => h.object.isMesh && isVisible(h.object));
  if (hit && hit.object.userData.type === WebIFC.IFCSPACE) selectSpace(hit.object.userData.eid);
  else if (!hit) closeCard();
});

function selectSpace(eid) {
  selected = eid;
  paintSpaces();
  const s = spaces.get(eid);
  const st = storeys.find((x) => x.id === s.storeyId);
  const d = rooms[s.num] || {};
  $('cName').textContent = `${s.num} ${s.name}`;
  $('cFloor').textContent = st ? `${st.name} · IFC 실 번호 ${s.num}` : `IFC 실 번호 ${s.num}`;
  const body = $('cBody');
  body.replaceChildren();
  if (!d.count) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = '이 실에는 보관 중인 유물이 없어요.';
    body.appendChild(p);
  } else {
    const grid = document.createElement('div');
    grid.className = 'grid';
    const box = (label, value, cls) => {
      const b = document.createElement('div'); b.className = 'box';
      const l = document.createElement('div'); l.className = 'l'; l.textContent = label;
      const v = document.createElement('div'); v.className = cls; v.textContent = value;
      b.append(l, v); grid.appendChild(b);
    };
    box('보관 유물', `${d.count.toLocaleString('ko-KR')}점`, 'n');
    box('수장률', d.capacity ? `${Math.round((d.count / d.capacity) * 100)}%` : '-', 'n');
    if (d.temp != null) box('온도', `${d.temp} °C`, 'v');
    if (d.humidity != null) box('습도', `${d.humidity} %`, 'v');
    body.appendChild(grid);
    if (d.items?.length) {
      const chips = document.createElement('div'); chips.className = 'chips';
      for (const [n, c] of d.items) { const sp = document.createElement('span'); sp.textContent = `${n} ${c.toLocaleString('ko-KR')}`; chips.appendChild(sp); }
      body.appendChild(chips);
    }
  }
  // storage rooms with a structural result get two tabs: 유물 / 구조 — keeps the card short on phones
  if (d.zone && structure?.zones?.[d.zone]) {
    const artifactPart = document.createElement('div');
    artifactPart.append(...body.childNodes);
    const structPart = structureSection(d.zone);
    structPart.hidden = true;
    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    const mkTab = (label, show, on) => {
      const t = document.createElement('button');
      t.type = 'button'; t.textContent = label; if (on) t.classList.add('on');
      t.addEventListener('click', () => {
        tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === t));
        artifactPart.hidden = show !== artifactPart; structPart.hidden = show !== structPart;
        shiftView();
      });
      tabs.appendChild(t);
    };
    mkTab('유물 보관', artifactPart, true);
    mkTab('구조 검토', structPart, false);
    body.append(tabs, artifactPart, structPart);
  }
  $('card').hidden = false;
  document.body.classList.add('card-open');
  shiftView();
}
// "구조 검토" block: max allowable floor load of this storage room by reinforcement ratio
function structureSection(zoneKey) {
  const z = structure.zones[zoneKey];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const sec = el('div', 'struct');
  sec.appendChild(el('h3', null, '바닥 최대 수용하중'));
  const ai = z.rho_applied != null ? structure.rho.indexOf(z.rho_applied) : -1;
  const head = el('div', 'struct-head');
  if (ai >= 0) {
    head.appendChild(el('div', 'sv', `${z.q_kPa[ai].toFixed(1)} kPa`));
    head.appendChild(el('div', 'sl', `${z.q_tm2[ai].toFixed(2)} t/m² · 철근비 ρ=${z.rho_applied.toFixed(2)}% 적용`));
  } else {
    head.appendChild(el('div', 'sv warn', '철근비 상향 필요'));
    head.appendChild(el('div', 'sl', `자중·활하중이 커서 기본 철근비(0.60%)로는 ${z.q_kPa[1].toFixed(1)} kPa`));
  }
  sec.appendChild(head);
  const max = Math.max(...Object.values(structure.zones).flatMap((x) => x.q_kPa));
  const bars = el('div', 'bars');
  structure.rho.forEach((r, i) => {
    const row = el('div', 'bar-row' + (i === ai ? ' on' : ''));
    row.appendChild(el('span', 'bl', `ρ ${r.toFixed(2)}%`));
    const track = el('span', 'bt');
    const fill = el('i');
    fill.style.width = `${(z.q_kPa[i] / max) * 100}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', 'bv', z.q_kPa[i] > 0 ? `${z.q_kPa[i].toFixed(1)}` : '불가'));
    bars.appendChild(row);
  });
  sec.appendChild(bars);
  sec.appendChild(el('div', 'note', `수장고 구역 ${zoneKey} (${z.name}) · Robot Structural Analysis 결과 · 단위 kPa`));
  return sec;
}

function closeCard() {
  selected = null;
  $('card').hidden = true;
  document.body.classList.remove('card-open');
  shiftView();
  paintSpaces();
}
$('cardClose').addEventListener('click', closeCard);
$('guideOk').addEventListener('click', () => {
  $('guide').hidden = true;
  try { localStorage.setItem('guideSeen', '1'); } catch {}
});

window.__viewer = { camera, spaces, THREE };
load().catch((err) => {
  console.error(err);
  setMsg(`모델을 불러오지 못했어요: ${err.message}`);
  document.querySelector('.spinner')?.remove();
});
