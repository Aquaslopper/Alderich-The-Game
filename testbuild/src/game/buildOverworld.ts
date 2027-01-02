import * as THREE from 'three';
import { BuiltZone, Interactable } from './zones';
import { CollisionWorld } from './collision';
import { BatchSet, OW_TILES, ENV_TILES, VIL_TILES } from './meshBatcher';
import {
  buildCottage, buildFarLanternShrine, buildGothicGate, buildBannerPole,
} from './props';
import { FxManager } from './sprites';
import { PS1Assets, injectVertexSnap } from './ps1Renderer';
import {
  TOWN_MARKERS, RUIN_MARKERS, ALL_MARKERS, OW_ROADS, EXTRA_RUIN_TRAILS, TOWN_BY_ID,
  atlasToWorld, worldToAtlas,
} from '../data/lore';

// Integer value noise ported from src/overworld.c (noise_hash, smooth_step, value_noise).
function noiseHash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519 | 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  h ^= h >>> 16;
  return h & 1023;
}

function smoothStep(t: number): number {
  return (t * t * (3072 - 2 * t)) / (1024 * 1024);
}

function valueNoise(x: number, z: number, cell: number, seed: number): number {
  const fx = Math.floor(x / cell), fz = Math.floor(z / cell);
  const tx = ((x - fx * cell) * 1024) / cell;
  const tz = ((z - fz * cell) * 1024) / cell;
  const sx = smoothStep(tx), sz = smoothStep(tz);
  const a = noiseHash(fx, fz, seed), b = noiseHash(fx + 1, fz, seed);
  const c = noiseHash(fx, fz + 1, seed), d = noiseHash(fx + 1, fz + 1, seed);
  const top = a + (b - a) * (sx / 1024);
  const bot = c + (d - c) * (sx / 1024);
  return top + (bot - top) * (sz / 1024);
}

// Canonical region anchors from src/overworld.c OW_ANCHORS (atlas % coords), scaled heights.
const OW_ANCHORS = [
  { ax: 71, az: 24, height: 34, radius: 11 },  // Ironhold, Ashen Marches
  { ax: 65, az: 18, height: 25, radius: 10 },  // Highcrag, the Dwarf Gate
  { ax: 80, az: 44, height: 12, radius: 10 },  // Thornwatch, Thornwood
  { ax: 84, az: 54, height: 8, radius: 8 },    // Eastern Ford
  { ax: 47, az: 46, height: 8, radius: 9 },    // Alderhelm, Hill of Crowns
  { ax: 61, az: 40, height: -17, radius: 8 },  // Lake Mirrormere basin
  { ax: 60, az: 35, height: -4, radius: 5 },   // The Lamp Shore
  { ax: 46, az: 83, height: -3, radius: 12 },  // Mournlands depression
  { ax: 50, az: 79, height: -2, radius: 8 },   // Barrowgate, the Last Gate
];

const WATER_LEVEL = 0;
export const OW_BOUNDS = { minX: -630, maxX: 630, minZ: -630, maxZ: 630 };

const ROAD_LINES: Array<[number, number, number, number]> = [];
for (const [aId, bId] of OW_ROADS) {
  const a = TOWN_BY_ID[aId], b = TOWN_BY_ID[bId];
  if (!a || !b) continue;
  const pa = atlasToWorld(a.atlas.x, a.atlas.y);
  const pb = atlasToWorld(b.atlas.x, b.atlas.y);
  ROAD_LINES.push([pa.x, pa.z, pb.x, pb.z]);
}
for (const tr of EXTRA_RUIN_TRAILS) {
  const pa = atlasToWorld(tr.from.x, tr.from.z);
  const pb = atlasToWorld(tr.to.x, tr.to.z);
  ROAD_LINES.push([pa.x, pa.z, pb.x, pb.z]);
}

function distToSeg(px: number, pz: number, x0: number, z0: number, x1: number, z1: number): number {
  const dx = x1 - x0, dz = z1 - z0;
  const len2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / len2));
  return Math.hypot(px - (x0 + t * dx), pz - (z0 + t * dz));
}

export function distanceToRoad(wx: number, wz: number): number {
  let best = 99999;
  for (const [x0, z0, x1, z1] of ROAD_LINES) {
    if (wx < Math.min(x0, x1) - 30 || wx > Math.max(x0, x1) + 30 || wz < Math.min(z0, z1) - 30 || wz > Math.max(z0, z1) + 30) continue;
    const d = distToSeg(wx, wz, x0, z0, x1, z1);
    if (d < best) best = d;
  }
  return best;
}

export const ROAD_HALF = 5.2;

export function overworldHeight(x: number, z: number): number {
  const ax = x / 12 + 50;
  const az = z / 12 + 50;
  let h = Math.floor((valueNoise((x + 700) * 1.2, (z + 700) * 1.2, 150, 17) * 12) / 1024);
  h += Math.floor((valueNoise((x + 700) * 1.2, (z + 700) * 1.2, 62, 41) * 5) / 1024);
  h += 1.8;

  for (const an of OW_ANCHORS) {
    const dx = ax - an.ax, dz = az - an.az;
    const d2 = dx * dx + dz * dz;
    const r2 = an.radius * an.radius;
    if (d2 < r2) h += ((an.height * (r2 - d2)) / r2) * 0.42;
  }

  // Western Sea of Storms coast ramp (around atlas.x = 19)
  const coastX = -372 + ((valueNoise(x * 0.3 + 900, z * 0.3 + 900, 80, 77) - 512) / 512) * 22;
  const inLake = (ax - 61) * (ax - 61) + (az - 40) * (az - 40) < 38;
  if (x < coastX) h -= (coastX - x) * 0.34;
  if (!inLake && x >= coastX && h < 2.0) h = 2.0;
  if (inLake) {
    const ld = Math.hypot(ax - 61, az - 40);
    if (ld < 4.5) h = Math.min(h, -5.5 + ld * 0.4);
  }

  // Town & ruin flat buildable plateaus (lift_town in overworld.c)
  for (const m of ALL_MARKERS) {
    const dx = x - m.worldX, dz = z - m.worldZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < 46 * 46) {
      const d = Math.sqrt(d2);
      const blend = d < 22 ? 1 : Math.max(0, 1 - (d - 22) / 24);
      const target = Math.max(h, 3.4);
      h = h * (1 - blend) + target * blend;
    }
  }
  return h;
}

export function overworldRegionAt(x: number, z: number): string {
  const a = worldToAtlas(x, z);
  if (a.z > 74) return 'Mournlands';
  let best = 'Crownlands';
  let bestD = Infinity;
  for (const id in TOWN_BY_ID) {
    const t = TOWN_BY_ID[id];
    if (t.id === 'velmora-ruin') continue;
    const w = atlasToWorld(t.atlas.x, t.atlas.y);
    const d = (w.x - x) ** 2 + (w.z - z) ** 2;
    if (d < bestD) { bestD = d; best = t.region; }
  }
  return best;
}

export const OW_REGION_FOG: Record<string, { hex: number; near: number; far: number }> = {
  Crownlands: { hex: 0x1e2533, near: 40, far: 195 },
  Stormreach: { hex: 0x1f2f40, near: 36, far: 185 },
  'Ashen Marches': { hex: 0x2c2428, near: 34, far: 175 },
  Thornwood: { hex: 0x172823, near: 24, far: 135 },
  'Lake Mirrormere': { hex: 0x1f3340, near: 30, far: 160 },
  Mournlands: { hex: 0x282733, near: 20, far: 110 },
};

type BiomeKind = 'grass' | 'forest' | 'ash' | 'rock' | 'snow' | 'road' | 'roadMoss' | 'waterDeep' | 'waterShallow' | 'waterFoam' | 'shore';

function biomeAt(x: number, z: number, h: number): BiomeKind {
  const az = z / 12 + 50;
  const ax = x / 12 + 50;
  let kind: BiomeKind = 'grass';
  if (h < -4.5) kind = 'waterDeep';
  else if (h < 0.25) kind = 'waterShallow';
  else if (h < 1.8) kind = 'shore';
  else if (az > 73.5) kind = 'ash';
  else if (ax > 57 && az < 32) kind = h > 28 ? 'snow' : 'rock';
  else if (ax > 69 && az > 33 && az < 63) kind = 'forest';
  else kind = 'grass';

  if (kind !== 'waterDeep' && kind !== 'waterShallow' && kind !== 'shore') {
    if (distanceToRoad(x, z) < ROAD_HALF) kind = az > 72 ? 'roadMoss' : 'road';
  }
  if (kind === 'waterShallow') {
    const nearLand = overworldHeight(x + 8, z) >= 0.3 || overworldHeight(x - 8, z) >= 0.3 ||
                     overworldHeight(x, z + 8) >= 0.3 || overworldHeight(x, z - 8) >= 0.3;
    if (nearLand) kind = 'waterFoam';
  }
  return kind;
}

function tileForBiome(k: BiomeKind, x: number, z: number): { t: typeof OW_TILES.grassA; flatWater: boolean; shadeMul: number } {
  const v = Math.abs(Math.sin(x * 12.9898 + z * 78.233)) % 1;
  switch (k) {
    case 'grass': return { t: v < 0.5 ? OW_TILES.grassA : OW_TILES.grassB, flatWater: false, shadeMul: 1 };
    case 'forest': return { t: v < 0.5 ? OW_TILES.forestA : OW_TILES.forestB, flatWater: false, shadeMul: 0.95 };
    case 'ash': return { t: v < 0.76 ? OW_TILES.ashA : OW_TILES.ashB, flatWater: false, shadeMul: 1.2 };
    case 'rock': return { t: v < 0.5 ? OW_TILES.rockA : OW_TILES.rockB, flatWater: false, shadeMul: 1.0 };
    case 'snow': return { t: OW_TILES.rockB, flatWater: false, shadeMul: 1.35 };
    case 'road': return { t: v < 0.5 ? OW_TILES.roadA : v < 0.85 ? OW_TILES.roadB : OW_TILES.roadC, flatWater: false, shadeMul: 1.08 };
    case 'roadMoss': return { t: v < 0.5 ? OW_TILES.roadC : OW_TILES.roadD, flatWater: false, shadeMul: 1.0 };
    case 'waterDeep': return { t: OW_TILES.waterDeep, flatWater: true, shadeMul: 1.15 };
    case 'waterShallow': return { t: OW_TILES.waterShallow, flatWater: true, shadeMul: 1.15 };
    case 'waterFoam': return { t: OW_TILES.waterFoam, flatWater: true, shadeMul: 1.18 };
    case 'shore': return { t: OW_TILES.shore, flatWater: false, shadeMul: 1.1 };
  }
}

export function buildOverworld(assets: PS1Assets, _fx: FxManager): BuiltZone {
  void _fx;
  const root = new THREE.Group();
  const collision = new CollisionWorld();
  const interactables: Interactable[] = [];
  const spawns: BuiltZone['spawns'] = [];
  const flameSpots: NonNullable<BuiltZone['flameSpots']> = [];

  const canStand = (x: number, z: number) =>
    x > -620 && x < 620 && z > -620 && z < 620 && overworldHeight(x, z) >= -0.2;

  // Bake 160x160 quads (8 units each) into 10x10 chunks of 16x16 quads.
  const STEP = 8, N = 160, X0 = -640, Z0 = -640;
  const hGrid = new Float32Array((N + 1) * (N + 1));
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) hGrid[j * (N + 1) + i] = overworldHeight(X0 + i * STEP, Z0 + j * STEP);
  }
  const hg = (i: number, j: number) => hGrid[Math.max(0, Math.min(N, j)) * (N + 1) + Math.max(0, Math.min(N, i))];

  const CHUNK_Q = 16, CHUNKS = N / CHUNK_Q;
  const chunkMeshes: Array<{ obj: THREE.Mesh; cx: number; cz: number }> = [];

  for (let cj = 0; cj < CHUNKS; cj++) {
    for (let ci = 0; ci < CHUNKS; ci++) {
      const buckets = new Map<string, { pos: number[]; uv: number[]; col: number[]; idx: number[]; n: number; t: typeof OW_TILES.grassA }>();
      for (let j = 0; j < CHUNK_Q; j++) {
        for (let i = 0; i < CHUNK_Q; i++) {
          const gi = ci * CHUNK_Q + i, gj = cj * CHUNK_Q + j;
          const wx = X0 + gi * STEP, wz = Z0 + gj * STEP;
          const h00 = hg(gi, gj), h10 = hg(gi + 1, gj), h01 = hg(gi, gj + 1), h11 = hg(gi + 1, gj + 1);
          const cx = wx + STEP * 0.5, cz = wz + STEP * 0.5;
          const ch = (h00 + h10 + h01 + h11) * 0.25;
          const kind = biomeAt(cx, cz, ch);
          const info = tileForBiome(kind, cx, cz);
          const key = `${info.t.u},${info.t.y}`;
          let b = buckets.get(key);
          if (!b) {
            b = { pos: [], uv: [], col: [], idx: [], n: 0, t: info.t };
            buckets.set(key, b);
          }
          const y0 = info.flatWater ? WATER_LEVEL : h00;
          const y1 = info.flatWater ? WATER_LEVEL : h10;
          const y2 = info.flatWater ? WATER_LEVEL : h11;
          const y3 = info.flatWater ? WATER_LEVEL : h01;
          b.pos.push(wx, y0, wz, wx + STEP, y1, wz, wx + STEP, y2, wz + STEP, wx, y3, wz + STEP);

          const u0 = (info.t.u + 0.2) / 256, u1 = (info.t.u + 63.8) / 256;
          const vT = 1 - (info.t.y + 0.2) / 256, vB = 1 - (info.t.y + 63.8) / 256;
          b.uv.push(u0, vT, u1, vT, u1, vB, u0, vB);

          const hW = hg(gi - 1, gj), hE = hg(gi + 1, gj);
          const sh = Math.max(0.7, Math.min(1.2, 0.95 + (hW - hE) * 0.03)) * info.shadeMul;
          for (let k = 0; k < 4; k++) b.col.push(sh, sh, sh);
          b.idx.push(b.n, b.n + 3, b.n + 2, b.n, b.n + 2, b.n + 1);
          b.n += 4;
        }
      }
      const geo = new THREE.BufferGeometry();
      const posAll: number[] = [], uvAll: number[] = [], colAll: number[] = [], idxAll: number[] = [];
      const mats: THREE.MeshBasicMaterial[] = [];
      let vOff = 0, iStart = 0;
      buckets.forEach((b) => {
        posAll.push(...b.pos); uvAll.push(...b.uv); colAll.push(...b.col);
        for (const ix of b.idx) idxAll.push(ix + vOff);
        geo.addGroup(iStart, b.idx.length, mats.length);
        iStart += b.idx.length;
        vOff += b.n;
        const mat = new THREE.MeshBasicMaterial({ map: assets.textures.ow_atlas, vertexColors: true, side: THREE.DoubleSide });
        injectVertexSnap(mat);
        mats.push(mat);
      });
      geo.setAttribute('position', new THREE.Float32BufferAttribute(posAll, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvAll, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colAll, 3));
      geo.setIndex(idxAll);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mats);
      root.add(mesh);
      chunkMeshes.push({
        obj: mesh,
        cx: X0 + (ci * CHUNK_Q + CHUNK_Q / 2) * STEP,
        cz: Z0 + (cj * CHUNK_Q + CHUNK_Q / 2) * STEP,
      });
    }
  }

  // Deep water floor plane beneath sunken terrain so no void shows through
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshBasicMaterial({ color: 0x15202b }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -11;
  root.add(floor);

  const localCb = {
    addCircle: (x: number, z: number, r: number) => collision.addCircle(x, z, r),
    addBox: (cx: number, cz: number, hw: number, hd: number) => collision.addBox(cx, cz, hw, hd),
    addFlame: (x: number, y: number, z: number, size = 2.4) => { flameSpots.push({ x, y, z, size }); },
  };
  const props = new BatchSet();

  // Forests, Thornwood pines, Mournlands dead trees (deterministic seed)
  let seed = 41286;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 2400; i++) {
    const wx = (rnd() - 0.5) * 1220, wz = (rnd() - 0.5) * 1220;
    const ax = wx / 12 + 50, az = wz / 12 + 50;
    const h = overworldHeight(wx, wz);
    if (h < 2.2) continue;
    if (distanceToRoad(wx, wz) < 10.5) continue;
    let nearM = false;
    for (const m of ALL_MARKERS) {
      if ((wx - m.worldX) ** 2 + (wz - m.worldZ) ** 2 < 44 * 44) { nearM = true; break; }
    }
    if (nearM) continue;

    const inForest = ax > 68 && ax < 95 && az > 32 && az < 64;
    const inMourn = az > 73.5;
    const inMount = ax > 57 && az < 32;
    if (inMount && h > 16) continue;
    const keepProb = inForest ? 0.92 : inMourn ? 0.24 : 0.17;
    if (rnd() > keepProb) continue;

    if (inMourn) {
      const th = 5.5 + rnd() * 4;
      props.box('village', wx, h - 0.4, wz, 0.55, th, 0.55, { side: VIL_TILES.planks, shade: 0.52, shadeBottom: 0.32 });
      props.box('village', wx + 1.2, h + th * 0.6, wz, 2.6, 0.26, 0.26, { side: VIL_TILES.planks, yaw: 0.5, shade: 0.48 });
      props.box('village', wx - 1.0, h + th * 0.8, wz + 0.5, 2.4, 0.22, 0.22, { side: VIL_TILES.planks, yaw: -0.6, shade: 0.48 });
      collision.addCircle(wx, wz, 0.65);
    } else {
      const th = 6.5 + rnd() * 6.5;
      props.box('village', wx, h - 0.4, wz, 0.7, th * 0.55, 0.7, { side: VIL_TILES.planks, shade: 0.72, shadeBottom: 0.55 });
      props.cone('ow', wx, h + th * 0.32, wz, 2.7, 0.25, th * 0.62, 6, OW_TILES.forestA, undefined, 0.9);
      props.cone('ow', wx, h + th * 0.62, wz, 1.9, 0.12, th * 0.5, 6, OW_TILES.forestA, undefined, 1.05);
      collision.addCircle(wx, wz, 0.85);
    }
  }

  // Mountain & scree boulders
  for (let i = 0; i < 380; i++) {
    const wx = (rnd() - 0.5) * 1200, wz = (rnd() - 0.5) * 1200;
    const ax = wx / 12 + 50, az = wz / 12 + 50;
    const h = overworldHeight(wx, wz);
    if (h < 1.8 || distanceToRoad(wx, wz) < 8.5) continue;
    let nearM = false;
    for (const m of ALL_MARKERS) {
      if ((wx - m.worldX) ** 2 + (wz - m.worldZ) ** 2 < 36 * 36) { nearM = true; break; }
    }
    if (nearM) continue;
    if (ax < 56 && az > 30 && rnd() < 0.7) continue;
    const s = 1.6 + rnd() * 3.2;
    props.box('ow', wx, h - 0.5, wz, s, s * 0.8, s * 0.9, { side: OW_TILES.rockA, yaw: rnd() * 3.14, shade: 0.98, shadeBottom: 0.7 });
    collision.addCircle(wx, wz, s * 0.55);
  }

  // Settlement markers at exact canonical coordinates
  for (const m of TOWN_MARKERS) {
    const t = m.town!;
    const gy = overworldHeight(m.worldX, m.worldZ);
    const bx = m.worldX, bz = m.worldZ;
    props.box('ow', bx, gy - 0.1, bz, 30, 0.35, 30, { side: OW_TILES.roadA, top: OW_TILES.roadB, shade: 1.0 });

    if (t.type === 'capital') {
      props.box('env', bx, gy, bz, 14, 11, 12, { side: ENV_TILES.ashlarB, top: ENV_TILES.ashlarB, shade: 1.35, shadeBottom: 1.0 });
      props.gableRoof('village', bx, gy + 11, bz, 14, 6, 12, VIL_TILES.slate, 'env', ENV_TILES.ashlarB, 0, 1.2);
      for (const sx of [-8.5, 8.5]) {
        for (const sz of [-7.5, 7.5]) {
          props.cone('env', bx + sx, gy, bz + sz, 3.2, 2.9, 15, 8, ENV_TILES.ashlarB, undefined, 1.3);
          props.cone('village', bx + sx, gy + 15, bz + sz, 3.5, 0.15, 7.5, 8, VIL_TILES.slate, undefined, 1.1);
        }
      }
      buildBannerPole(props, bx - 10, gy, bz + 14, VIL_TILES.bannerCrown);
      buildBannerPole(props, bx + 10, gy, bz + 14, VIL_TILES.bannerCrown);
      collision.addBox(bx, bz, 11, 10);
    } else if (t.type === 'stronghold') {
      props.box('env', bx, gy, bz, 16, 13, 14, { side: ENV_TILES.slab, top: ENV_TILES.slab, shade: 1.05, shadeBottom: 0.8 });
      props.gableRoof('village', bx, gy + 13, bz, 16, 7, 14, VIL_TILES.stoneRoof, 'env', ENV_TILES.slab, 0, 1.1);
      for (const sx of [-10, 10]) {
        props.cone('env', bx + sx, gy, bz, 4.2, 3.8, 18, 8, ENV_TILES.mossAshlar, undefined, 1.05);
        props.cone('village', bx + sx, gy + 18, bz, 4.6, 0.2, 8, 8, VIL_TILES.stoneRoof, undefined, 1.1);
      }
      localCb.addFlame(bx, gy + 2.5, bz + 11, 4);
      collision.addBox(bx, bz, 12, 10);
    } else if (t.type === 'port' || t.type === 'quay') {
      buildCottage(props, localCb, bx - 8, bz - 3, gy, 7, 8, 5, 4, 0, { lit: true });
      buildCottage(props, localCb, bx + 8, bz - 3, gy, 7, 8, 5, 4, 0, { lit: true });
      props.cone('env', bx, gy, bz - 9, 3.6, 2.4, 20, 8, ENV_TILES.ashlarB, undefined, 1.2);
      props.cone('village', bx, gy + 23.5, bz - 9, 3.2, 0.2, 4.5, 8, VIL_TILES.slate, undefined, 1.1);
      localCb.addFlame(bx, gy + 21.2, bz - 9, 5);
      collision.addCircle(bx, bz - 9, 3.6);
    } else {
      const roofT = t.region === 'Thornwood' ? VIL_TILES.thatch : VIL_TILES.slate;
      buildCottage(props, localCb, bx - 8, bz - 4, gy, 6.5, 7, 4.5, 4, 0, { roofTile: roofT });
      buildCottage(props, localCb, bx + 8, bz - 4, gy, 6.5, 7, 4.5, 4, 0, { roofTile: VIL_TILES.slate });
      buildCottage(props, localCb, bx, bz - 12, gy, 7, 6.5, 5, 4, 0, { roofTile: VIL_TILES.slate });
      props.box('env', bx, gy, bz + 3, 3.2, 11, 3.2, { side: ENV_TILES.mossAshlar, shade: 1.05 });
      props.cone('village', bx, gy + 11, bz + 3, 2.8, 0.1, 4, 4, VIL_TILES.slate, undefined, 1.05);
      collision.addBox(bx, bz + 3, 1.8, 1.8);
    }

    interactables.push({
      id: `enter_${m.id}`,
      type: 'enter',
      x: m.worldX, y: gy, z: m.worldZ + 14,
      radius: 26,
      label: `ENTER ${m.name.toUpperCase()}`,
      targetZone: m.zoneId,
      marker: m,
    });
  }

  // Ruin markers at canonical region coordinates
  for (const m of RUIN_MARKERS) {
    const gy = overworldHeight(m.worldX, m.worldZ);
    const bx = m.worldX, bz = m.worldZ;
    buildGothicGate(props, localCb, bx, gy, bz, 11, 13, 0);
    for (const sx of [-14, 14]) {
      props.cone('env', bx + sx, gy - 0.2, bz + 4, 2.2, 1.8, sx < 0 ? 6 : 4.5, 6, ENV_TILES.mossAshlar, ENV_TILES.slab, 0.85);
      collision.addCircle(bx + sx, bz + 4, 2.2);
    }
    props.box('env', bx - 8.5, gy, bz + 7, 1.5, 1.4, 1.5, { side: ENV_TILES.slab, shade: 0.9 });
    props.box('env', bx + 8.5, gy, bz + 7, 1.5, 1.4, 1.5, { side: ENV_TILES.slab, shade: 0.9 });
    localCb.addFlame(bx - 8.5, gy + 1.4, bz + 7, 3.5);
    localCb.addFlame(bx + 8.5, gy + 1.4, bz + 7, 3.5);

    if (m.id === 'velmora-mournstone-vault' || m.id === 'barrowgate-last-gate') {
      for (let k = 0; k < 7; k++) {
        const ang = (k / 7) * Math.PI * 2;
        props.box('village', bx + Math.cos(ang) * 22, gy, bz + Math.sin(ang) * 22, 2.2, 1.3, 1.6, { side: VIL_TILES.plaster, yaw: ang, shade: 0.85, shadeBottom: 0.55 });
      }
    }

    interactables.push({
      id: `enter_ruin_${m.id}`,
      type: 'enter',
      x: bx, y: gy, z: bz + 9,
      radius: 27,
      label: `ENTER ${m.name.toUpperCase()}`,
      targetZone: m.zoneId,
      marker: m,
    });
  }

  // Roadside Far Lantern way-shrines on long routes
  const wayLights = [
    { ax: 46, az: 49.5, name: "Way Lantern of the King's Road" },
    { ax: 49, az: 65, name: 'Silverflow Wayside Lantern' },
    { ax: 47, az: 75.5, name: 'Lantern Before the Last Gate' },
    { ax: 62, az: 35.5, name: 'Mirrormere Ferry Lantern' },
  ];
  for (const wl of wayLights) {
    const w = atlasToWorld(wl.ax, wl.az);
    const gy = overworldHeight(w.x, w.z);
    buildFarLanternShrine(props, localCb, w.x + 11, gy, w.z);
    interactables.push({
      id: `way_lantern_${wl.ax}_${wl.az}`,
      type: 'lantern',
      x: w.x + 11, y: gy, z: w.z + 3,
      radius: 9,
      label: 'REST AT FAR LANTERN',
      loreTitle: wl.name,
    });
  }

  // Roaming overworld wildlife & the fallen (biome-appropriate from monsters.json)
  for (let i = 0; i < 130; i++) {
    const ax = 21 + rnd() * 70, az = 19 + rnd() * 69;
    const w = atlasToWorld(ax, az);
    if (overworldHeight(w.x, w.z) < 1.8) continue;
    let nearMarker = false;
    for (const m of ALL_MARKERS) {
      const safeR = m.kind === 'town' ? 60 : 36;
      if ((w.x - m.worldX) ** 2 + (w.z - m.worldZ) ** 2 < safeR * safeR) { nearMarker = true; break; }
    }
    if (nearMarker) continue;

    let pool = ['wolf', 'hollow-sentinel'];
    let scale = 0.85;
    if (az > 73.5) {
      pool = ['skeleton', 'wraith', 'mournland-hound', 'grey-wight'];
      scale = 1.35;
    } else if (ax > 68 && az > 32 && az < 64) {
      pool = ['wolf', 'mournland-hound', 'corrupted-warden'];
      scale = 1.0;
    } else if (ax > 57 && az < 32) {
      pool = ['mournland-hound', 'corrupted-warden', 'hollow-sentinel'];
      scale = 1.05;
    } else if (ax < 33) {
      pool = ['wolf', 'corrupted-warden'];
      scale = 0.9;
    }
    spawns.push({ archetype: pool[Math.floor(rnd() * pool.length)], x: w.x, z: w.z, levelScale: scale });
  }

  for (const m of RUIN_MARKERS) {
    const guards = m.threat >= 4 ? ['corrupted-warden', 'wraith'] : m.threat >= 3 ? ['skeleton', 'mournland-hound'] : ['skeleton', 'wolf'];
    const count = m.threat >= 4 ? 3 : 2;
    for (let g = 0; g < count; g++) {
      spawns.push({
        archetype: guards[g % guards.length],
        x: m.worldX + (g === 0 ? -13 : g === 1 ? 13 : 0),
        z: m.worldZ + 26 + g * 2,
        levelScale: 0.85 + m.threat * 0.1,
      });
    }
  }

  root.add(props.build(assets.textures));

  // Floating map icons above landmarks using icons_atlas.png
  const iconBillboards: THREE.Object3D[] = [];
  for (const m of ALL_MARKERS) {
    const geo = new THREE.PlaneGeometry(4.6, 4.6);
    const mat = new THREE.MeshBasicMaterial({ map: assets.textures.icons_atlas, alphaTest: 0.4, side: THREE.DoubleSide });
    const uv = geo.attributes.uv.array as Float32Array;
    const u0 = (m.icon * 64 + 1) / 256, u1 = ((m.icon + 1) * 64 - 1) / 256;
    uv[0] = u0; uv[1] = 1; uv[2] = u1; uv[3] = 1; uv[4] = u0; uv[5] = 0; uv[6] = u1; uv[7] = 0;
    const im = new THREE.Mesh(geo, mat);
    im.position.set(m.worldX, overworldHeight(m.worldX, m.worldZ) + 23, m.worldZ);
    root.add(im);
    iconBillboards.push(im);
  }

  return {
    id: 'overworld',
    kind: 'overworld',
    name: 'The Alderich Overworld',
    subtitle: 'KINGDOM OF ALDERICH · FROSTMOON, YEAR 413',
    region: 'Crownlands',
    root,
    collision,
    interactables,
    npcs: [],
    spawns,
    heightAt: (x, z) => Math.max(-0.15, overworldHeight(x, z)),
    canStand,
    fogHex: OW_REGION_FOG.Crownlands.hex,
    fogNear: OW_REGION_FOG.Crownlands.near,
    fogFar: OW_REGION_FOG.Crownlands.far,
    ambientColor: 0x9aa6bc,
    ambientIntensity: 1.35,
    sunColor: 0xd8e0f0,
    sunIntensity: 0.55,
    bounds: { minX: -620, maxX: 620, minZ: -620, maxZ: 620 },
    spawnPoint: (() => {
      const w = atlasToWorld(TOWN_BY_ID.alderhelm.atlas.x, TOWN_BY_ID.alderhelm.atlas.y);
      return { x: w.x, z: w.z + 52, facing: Math.PI };
    })(),
    flameSpots,
    billboards: iconBillboards,
    extraUpdate: (_dt, time, camPos) => {
      for (const cm of chunkMeshes) {
        const dx = cm.cx - camPos.x, dz = cm.cz - camPos.z;
        cm.obj.visible = dx * dx + dz * dz < 290 * 290;
      }
      for (let i = 0; i < iconBillboards.length; i++) {
        const im = iconBillboards[i];
        im.visible = im.position.distanceTo(camPos) < 285;
        if (im.visible) {
          im.rotation.y = Math.atan2(camPos.x - im.position.x, camPos.z - im.position.z);
          im.position.y = overworldHeight(im.position.x, im.position.z) + 23 + Math.sin(time * 1.8 + i) * 0.7;
        }
      }
    },
  };
}
