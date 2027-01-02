import * as THREE from 'three';
import { BuiltZone, Interactable, NpcInstance, EnemySpawnDef } from './zones';
import { CollisionWorld } from './collision';
import { BatchSet, ENV_TILES, VIL_TILES, OW_TILES } from './meshBatcher';
import {
  buildCottage, buildLanternPost, buildFarLanternShrine, buildMarketStall, buildStoneWell,
  buildBannerPole, buildGothicGate, createChestMesh,
} from './props';
import { placeNpc } from './npcHelper';
import { FxManager } from './sprites';
import { PS1Assets } from './ps1Renderer';
import { Town, TOWN_BY_ID, ALL_MARKERS, skulls } from '../data/lore';

function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function seededRand(seedInit: number) {
  let s = seedInit || 12345;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Builds one of the canonical `notable` landmarks from towns.json. */
function buildNotable(
  b: BatchSet,
  cb: { addCircle(x: number, z: number, r: number): void; addBox(cx: number, cz: number, hw: number, hd: number): void; addFlame(x: number, y: number, z: number, size?: number): void },
  name: string,
  x: number, z: number, gy: number,
  town: Town,
  interactables: Interactable[],
): void {
  const low = name.toLowerCase();

  // Serrick's Stone: grey monolith with a knife driven into it (canonical Year 412 chronicle)
  if (low.includes('serrick')) {
    b.box('env', x, gy, z, 7, 0.5, 7, { side: ENV_TILES.slab, top: ENV_TILES.flagB, shade: 1.0 });
    b.box('env', x, gy + 0.5, z, 3.4, 7.8, 2.0, { side: ENV_TILES.mossAshlar, top: ENV_TILES.slab, shade: 0.95, shadeBottom: 0.75 });
    // Knife blade & cross-guard driven into the top of grey stone
    b.box('env', x + 0.3, gy + 8.1, z, 0.22, 2.2, 0.6, { side: ENV_TILES.ashlarB, kind: 'unlit', shade: 1.4, shadeBottom: 1.2 });
    b.box('env', x + 0.3, gy + 9.6, z, 1.8, 0.24, 0.32, { side: VIL_TILES.planks, kind: 'unlit', shade: 1.1 });
    cb.addCircle(x, z, 2.4);
    interactables.push({
      id: `lore_serrick`,
      type: 'lore',
      x, y: gy, z: z + 4.2,
      radius: 7,
      label: "READ SERRICK'S STONE",
      loreTitle: "Serrick's Stone · Eastern Ford",
      loreLines: [
        'A knife is driven into grey stone where Serrick the Ford-Keeper held the gap alone.',
        'In Fademoon 412 the grey wind came through here, and three Wardens were lost holding it. No body was found beside the knife.',
        'The border road is guarded because the grey wind uses it too. A name was cut into the Holt\'s bark — and is still unanswered.',
      ],
    });
    return;
  }

  if (low.includes('spire')) {
    // Tall wizard tower of the Circle of the Spheres
    b.cone('env', x, gy, z, 7.5, 6.2, 34, 10, ENV_TILES.ashlarB, ENV_TILES.slab, 1.2);
    b.cone('village', x, gy + 34, z, 7.5, 0.3, 18, 10, VIL_TILES.slateDark, undefined, 1.1);
    b.cone('env', x, gy, z, 10, 9, 2.2, 10, ENV_TILES.mossAshlar, ENV_TILES.ashlarA, 1.0);
    // Glowing arched windows band
    b.box('village', x, gy + 24, z + 6.3, 2.2, 3.5, 0.2, { side: VIL_TILES.litWindow, kind: 'unlit', shade: 1.3 });
    cb.addCircle(x, z, 8.2);
    // Entrance arch to The Third Drawer Vault
    if (town.id === 'alderhelm') {
      b.box('village', x, gy + 2, z + 6.8, 4.5, 6, 0.6, { side: VIL_TILES.door, front: VIL_TILES.door, shade: 0.95 });
      interactables.push({
        id: 'enter_spire_drawer',
        type: 'enter',
        x, y: gy, z: z + 9.5,
        radius: 8.5,
        label: 'ENTER THE THIRD DRAWER VAULT',
        targetZone: 'dungeon:spire-third-drawer',
        loreTitle: 'Spire of the Circle',
      });
    } else {
      interactables.push({
        id: `lore_${low}`,
        type: 'lore',
        x, y: gy, z: z + 9.5,
        radius: 8,
        label: `READ ${name.toUpperCase()}`,
        loreTitle: name,
        loreLines: [town.description, `Local faith: ${town.services.faith}.`],
      });
    }
    return;
  }

  if (low.includes('hall of the sun') || (low.includes('hall') && town.type === 'capital')) {
    // Grand white-stone royal hall beneath Hill of Crowns
    b.box('env', x, gy, z, 26, 1.4, 22, { side: ENV_TILES.slab, top: ENV_TILES.ashlarB, shade: 1.2, shadeBottom: 1.1 });
    b.box('env', x, gy + 1.4, z, 23, 16, 19, { side: ENV_TILES.ashlarB, top: ENV_TILES.ashlarB, shade: 1.28, shadeBottom: 0.95 });
    b.gableRoof('village', x, gy + 17.4, z, 23, 10, 19, VIL_TILES.slate, 'env', ENV_TILES.ashlarB, 0, 1.2);
    // Front steps + arch columns & banners
    for (const sx of [-8, -4, 4, 8]) {
      b.box('env', x + sx, gy + 1.4, z + 10.5, 1.5, 12, 1.5, { side: ENV_TILES.ashlarB, shade: 1.35, shadeBottom: 1.0 });
    }
    b.box('env', x, gy + 1.4, z + 9.7, 5.2, 9, 0.5, { side: VIL_TILES.door, front: VIL_TILES.door, shade: 1.1 });
    buildBannerPole(b, x - 13, gy, z + 12, VIL_TILES.bannerCrown);
    buildBannerPole(b, x + 13, gy, z + 12, VIL_TILES.bannerCrown);
    cb.addBox(x, z, 13, 10.5);
    interactables.push({
      id: `lore_${low}`,
      type: 'lore',
      x, y: gy, z: z + 12.5,
      radius: 7.5,
      label: `READ ${name.toUpperCase()}`,
      loreTitle: name,
      loreLines: [town.description, `Inn: ${town.services.inn}.`, `Defence: ${town.services.defence}.`],
    });
    return;
  }

  if (low.includes('kiln') || low.includes('hearth of hesta') || low.includes('forge')) {
    // Stone kiln / hearth with glowing coals
    b.box('village', x, gy, z, 12, 10, 11, { side: VIL_TILES.foundation, top: VIL_TILES.stoneRoof, shade: 0.95, shadeBottom: 0.7 });
    b.cone('env', x, gy + 10, z, 3.4, 2.4, 9, 8, ENV_TILES.mossAshlar, ENV_TILES.slab, 0.9);
    b.box('village', x, gy + 1.2, z + 5.55, 5, 4.5, 0.3, { side: VIL_TILES.coals, kind: 'unlit', shade: 1.2, shadeBottom: 1.2 });
    cb.addBox(x, z, 6.2, 5.7);
    cb.addFlame(x, gy + 1.8, z + 5.8, 3.6);
    cb.addFlame(x, gy + 19.4, z, 3.0);
    interactables.push({
      id: `lore_${low}`,
      type: 'lore',
      x, y: gy, z: z + 8,
      radius: 7.5,
      label: `INSPECT ${name.toUpperCase()}`,
      loreTitle: name,
      loreLines: town.id === 'lamp-shore'
        ? [
            'Maren\'s Kiln fires the clay Veil lamps set adrift on the Still Lake.',
            'One of forty-three lamps set adrift at Mirrormere in Year 412 is marked with the name Tobin. It burned grey without heat.',
            'Maren the Lampwright stands by the shrine — speak with her about that grey lamp.',
          ]
        : [town.services.market, town.services.faith],
    });
    return;
  }

  if (low.includes('stone') || low.includes('compact')) {
    // Ancient carved stone monolith
    b.box('env', x, gy, z, 8, 0.6, 8, { side: ENV_TILES.ashlarA, top: ENV_TILES.slab, shade: 1.0 });
    b.box('env', x, gy + 0.6, z, 3.6, 8.5, 2.4, { side: ENV_TILES.slab, top: ENV_TILES.slab, shade: 1.05, shadeBottom: 0.8 });
    b.box('village', x, gy + 4, z + 1.25, 1.6, 3.2, 0.1, { side: VIL_TILES.litWindow, kind: 'unlit', shade: 0.9 });
    cb.addCircle(x, z, 2.8);
    interactables.push({
      id: `lore_${low}`,
      type: 'lore',
      x, y: gy, z: z + 4.5,
      radius: 7,
      label: `READ ${name.toUpperCase()}`,
      loreTitle: name,
      loreLines: [town.description, town.services.inn],
    });
    return;
  }

  if (low.includes('gap')) {
    // Dark root-lined hollow in the eastern treeline: entrance to Eastern Ford barrow
    b.box('env', x - 6, gy, z, 5, 11, 6, { side: ENV_TILES.mossAshlar, shade: 0.85 });
    b.box('env', x + 6, gy, z, 5, 11, 6, { side: ENV_TILES.mossAshlar, shade: 0.85 });
    b.box('env', x, gy + 8, z, 17, 4, 6, { side: ENV_TILES.archB, shade: 0.9 });
    cb.addBox(x - 6, z, 2.6, 3);
    cb.addBox(x + 6, z, 2.6, 3);
    interactables.push({
      id: 'enter_eastern_ford_barrows',
      type: 'enter',
      x, y: gy, z: z + 3,
      radius: 8.5,
      label: 'ENTER THE EASTERN FORD BARROW',
      targetZone: 'dungeon:eastern-ford',
      loreTitle: name,
    });
    return;
  }

  if (low.includes('barrow road') && town.id === 'barrowgate') {
    buildGothicGate(b, cb, x, gy, z, 8, 12, 0);
    interactables.push({
      id: 'enter_barrowgate_barrows',
      type: 'enter',
      x, y: gy, z: z + 4,
      radius: 8,
      label: 'ENTER THE BARROW ROAD BARROWS',
      targetZone: 'dungeon:barrowgate-last-gate',
      loreTitle: name,
    });
    return;
  }

  if (low.includes('tower')) {
    b.cone('env', x, gy, z, 6.2, 4.6, 26, 8, ENV_TILES.ashlarA, undefined, 1.1);
    b.cone('village', x, gy + 26, z, 5.6, 0.3, 9, 8, VIL_TILES.slate, undefined, 1.1);
    cb.addCircle(x, z, 6.4);
    cb.addFlame(x, gy + 27, z, 5);
    interactables.push({
      id: `lore_${low}`,
      type: 'lore',
      x, y: gy, z: z + 7,
      radius: 8,
      label: `INSPECT ${name.toUpperCase()}`,
      loreTitle: name,
      loreLines: [town.description, town.services.defence],
    });
    return;
  }

  // Default named hall (guild hall, counting-house, roll house, holl, inn hall, etc.)
  buildCottage(b, cb, x, z, gy, 18, 14, 9, 7, 0, { roofTile: town.region === 'Ashen Marches' ? VIL_TILES.stoneRoof : VIL_TILES.slate, lit: true });
  // Sign board above front door + banners
  b.box('village', x, gy + 7.2, z + 7.2, 5, 2.2, 0.2, { side: VIL_TILES.sign, front: VIL_TILES.sign, kind: 'unlit', shade: 1.15 });
  buildBannerPole(b, x - 11, gy, z + 8, town.region === 'Thornwood' ? VIL_TILES.bannerWarden : VIL_TILES.bannerCrown);
  interactables.push({
    id: `lore_${low}`,
    type: 'lore',
    x, y: gy, z: z + 10,
    radius: 8,
    label: `INSPECT ${name.toUpperCase()}`,
    loreTitle: name,
    loreLines: [`${name} — ${town.name}, ${town.region}.`, town.description, `Local services: ${town.services.market}`],
  });
}

function createHarborShip(scale = 1, darkSails = false): THREE.Group {
  // Low-poly PS1 cog ship built with wood planks & simple cloth sails
  const g = new THREE.Group();
  const hullMat = new THREE.MeshLambertMaterial({ color: darkSails ? 0x2c2626 : 0x4d3624, flatShading: true });
  const trimMat = new THREE.MeshLambertMaterial({ color: 0x2a1d14, flatShading: true });
  const mastMat = new THREE.MeshLambertMaterial({ color: 0x5e442c });
  const sailMat = new THREE.MeshLambertMaterial({ color: darkSails ? 0x24222a : 0xb8ad96, side: THREE.DoubleSide });

  const hull = new THREE.Mesh(new THREE.BoxGeometry(7 * scale, 3.6 * scale, 20 * scale), hullMat);
  hull.position.y = 1.4 * scale;
  g.add(hull);
  const bow = new THREE.Mesh(new THREE.ConeGeometry(4.6 * scale, 7 * scale, 4), hullMat);
  bow.rotation.x = Math.PI / 2;
  bow.rotation.y = Math.PI / 4;
  bow.position.set(0, 1.4 * scale, 12.5 * scale);
  bow.scale.set(1.06, 1, 0.78);
  g.add(bow);
  const castle = new THREE.Mesh(new THREE.BoxGeometry(6.2 * scale, 3 * scale, 5 * scale), trimMat);
  castle.position.set(0, 4.2 * scale, -6 * scale);
  g.add(castle);

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.28 * scale, 0.4 * scale, 20 * scale, 5), mastMat);
  mast.position.set(0, 11 * scale, 1.5 * scale);
  g.add(mast);
  const yard = new THREE.Mesh(new THREE.BoxGeometry(12 * scale, 0.3 * scale, 0.3 * scale), mastMat);
  yard.position.set(0, 18 * scale, 1.8 * scale);
  g.add(yard);
  const sail = new THREE.Mesh(new THREE.PlaneGeometry(11 * scale, 10 * scale), sailMat);
  sail.position.set(0, 12.5 * scale, 1.9 * scale);
  g.add(sail);

  return g;
}

export function buildSettlement(town: Town, assets: PS1Assets, _fx: FxManager): BuiltZone {
  void _fx;
  const root = new THREE.Group();
  const collision = new CollisionWorld();
  const interactables: Interactable[] = [];
  const npcs: NpcInstance[] = [];
  const spawns: EnemySpawnDef[] = []; // Settlements are safe zones
  const flameSpots: NonNullable<BuiltZone['flameSpots']> = [];

  const cb = {
    addCircle: (x: number, z: number, r: number) => collision.addCircle(x, z, r),
    addBox: (cx: number, cz: number, hw: number, hd: number) => collision.addBox(cx, cz, hw, hd),
    addFlame: (x: number, y: number, z: number, size = 2.4) => { flameSpots.push({ x, y, z, size }); },
  };

  const isCapital = town.type === 'capital' || town.type === 'stronghold';
  const half = town.type === 'capital' ? 92 : isCapital ? 80 : town.type === 'port' || town.type === 'quay' ? 76 : 68;
  const isStoneWall = isCapital || town.type === 'market town' || town.type === 'border watch' || town.type === 'gate-town' || town.type === 'river town';
  const isPort = town.type === 'port' || town.type === 'quay';

  const gy = 0;
  const heightAt = (_x: number, _z: number) => gy;

  const b = new BatchSet();
  const rand = seededRand(hashSeed(town.id));

  // Ground tiles across whole town footprint (extended margin outside walls)
  const ext = half + 26;
  for (let x = -ext; x < ext; x += 8) {
    for (let z = -ext; z < ext; z += 8) {
      const cx = x + 4, cz = z + 4;
      const onMainStreet = Math.abs(cx) < 9;
      const onCrossStreet = Math.abs(cz - 6) < 8;
      let t = isStoneWall ? ENV_TILES.flagA : VIL_TILES.dirt;
      let atlas = isStoneWall ? 'env' : 'village';
      if (onMainStreet || onCrossStreet || Math.hypot(cx, cz - 6) < 22) {
        t = ENV_TILES.cobble;
        atlas = 'env';
      }
      const sh = 0.92 + ((Math.floor(x * 7 + z * 13) & 3) * 0.03);
      b.box(atlas, cx, -1.0, cz, 8.05, 1.0, 8.05, { side: t, top: t, shade: sh, shadeBottom: sh, kind: 'lit' });
    }
  }

  // Perimeter walls / palisades with South Gate opening (gap in x = [-10, 10] at z = +half)
  const wallH = isStoneWall ? 12 : 9.5;
  const wallTile = isStoneWall ? ENV_TILES.mossAshlar : VIL_TILES.planks;
  const wallAtlas = isStoneWall ? 'env' : 'village';
  const seg = 10;
  for (let s = -half; s < half; s += seg) {
    const mid = s + seg / 2;
    // North wall
    b.box(wallAtlas, mid, gy, -half, seg + 0.1, wallH, 4, { side: wallTile, top: isStoneWall ? ENV_TILES.battlement : wallTile, shade: 1.0, shadeBottom: 0.72 });
    cb.addBox(mid, -half, seg / 2, 2.2);
    // East & West walls (West open harbor side if port? Ports keep quay open to harbour with dock bollards & seawall)
    if (!isPort || true) {
      b.box(wallAtlas, half, gy, mid, 4, wallH, seg + 0.1, { side: wallTile, top: isStoneWall ? ENV_TILES.battlement : wallTile, shade: 0.95, shadeBottom: 0.7 });
      cb.addBox(half, mid, 2.2, seg / 2);
    }
    // West wall for non-port towns; ports have low stone quay seawall on west so you can see the sea over it!
    if (!isPort) {
      b.box(wallAtlas, -half, gy, mid, 4, wallH, seg + 0.1, { side: wallTile, top: isStoneWall ? ENV_TILES.battlement : wallTile, shade: 0.95, shadeBottom: 0.7 });
      cb.addBox(-half, mid, 2.2, seg / 2);
    } else {
      b.box('env', -half, gy, mid, 3, 2.4, seg + 0.1, { side: ENV_TILES.slab, top: ENV_TILES.ashlarB, shade: 1.05, shadeBottom: 0.9 });
      cb.addBox(-half, mid, 1.6, seg / 2);
    }
    // South wall (leave main gate opening [-10,10])
    if (Math.abs(mid) > 12) {
      b.box(wallAtlas, mid, gy, half, seg + 0.1, wallH, 4, { side: wallTile, top: isStoneWall ? ENV_TILES.battlement : wallTile, shade: 1.0, shadeBottom: 0.72 });
      cb.addBox(mid, half, seg / 2, 2.2);
    }
  }
  // South Gatehouse arch
  buildGothicGate(b, cb, 0, gy, half, 15, wallH + 3, 0);
  buildBannerPole(b, -14, gy, half - 6, town.region === 'Thornwood' ? VIL_TILES.bannerWarden : VIL_TILES.bannerCrown);
  buildBannerPole(b, 14, gy, half - 6, town.region === 'Thornwood' ? VIL_TILES.bannerWarden : VIL_TILES.bannerCrown);

  // Corner towers for stone-walled towns
  if (isStoneWall) {
    for (const sx of [-half, half]) {
      for (const sz of [-half, half]) {
        b.cone('env', sx, gy, sz, 6.5, 5.6, wallH + 6, 8, ENV_TILES.ashlarA, undefined, 1.05);
        b.cone('village', sx, gy + wallH + 6, sz, 6.4, 0.3, 7, 8, VIL_TILES.slateDark, undefined, 1.05);
        cb.addCircle(sx, sz, 6.6);
      }
    }
  }

  // Exit interactable at South Gate (back to overworld, placed at this town's canonical marker)
  interactables.push({
    id: `exit_${town.id}`,
    type: 'exit',
    x: 0, y: gy, z: half - 2,
    radius: 12,
    label: `LEAVE ${town.name.toUpperCase()} · KING'S ROAD`,
    targetZone: 'overworld',
  });

  // Reserve spots so random cottages never overlap landmarks, lanterns, plaza, market or roads.
  const reserved: Array<{ x: number; z: number; r: number }> = [
    { x: 0, z: 0, r: 34 },                     // central plaza + well + stalls clear
    { x: 0, z: half - 16, r: 22 },             // gate approach
    { x: -18, z: half - 24, r: 12 },           // Far Lantern spot reserved
  ];
  // Landmarks from town.notable (all real strings from towns.json)
  const notablePositions = [
    { x: 0, z: -half + 26, w: 28 },              // North axis grand landmark (Hall of the Sun / Spire / Anvil Gate / Serrick's Stone etc.)
    { x: -half + 28, z: -half + 28, r: 18 },     // North-west notable
    { x: half - 28, z: -half + 28, r: 18 },      // North-east notable
  ];
  const isVelmoraLike = town.type === 'shrine';
  town.notable.slice(0, 3).forEach((nm, idx) => {
    const pos = notablePositions[idx] || notablePositions[0];
    if (pos.r) {
      buildNotable(b, cb, nm, pos.x, pos.z, gy, town, interactables);
      reserved.push({ x: pos.x, z: pos.z, r: 21 });
    } else {
      buildNotable(b, cb, nm, pos.x, pos.z, gy, town, interactables);
      reserved.push({ x: pos.x, z: pos.z, r: 24 });
      reserved.push({ x: pos.x, z: pos.z + 12, r: 16 }); // front forecourt clear
    }
  });

  // Far Lantern shrine on the plaza west side
  const flX = -20, flZ = half - 26;
  buildFarLanternShrine(b, cb, flX, gy, flZ);

  // Stone well near cross-street plaza
  buildStoneWell(b, cb, 15, gy, 12);

  // Market stalls around plaza (east/north of square), clear of roads
  const stallSpots: Array<[number, number, number]> = [
    [26, -6, -Math.PI / 2],
    [26, 22, -Math.PI / 2],
    [-24, 6, Math.PI / 2],
    [12, -14, Math.PI],
  ];
  stallSpots.forEach(([sx, sz, yaw], i) => {
    reserved.push({ x: sx, z: sz, r: 9 });
    buildMarketStall(b, cb, sx, gy, sz, yaw, i % 2 === 0 ? VIL_TILES.awning : VIL_TILES.bannerWarden);
  });

  // Lantern posts along the main cobbled street & cross-street
  for (let z = -half + 38; z <= half - 22; z += 24) {
    if (Math.abs(z - 6) < 12) continue;
    buildLanternPost(b, cb, -11, gy, z);
    buildLanternPost(b, cb, 11, gy, z);
  }

  // Smith forge yard on east side of town (anvil + glowing coal hearth + tool racks)
  const forgeX = half - 30, forgeZ = 22;
  b.box('village', forgeX, gy, forgeZ, 9, 5.5, 7, { side: VIL_TILES.foundation, top: VIL_TILES.stoneRoof, shade: 0.95, shadeBottom: 0.75 });
  b.box('village', forgeX - 1, gy + 1.5, forgeZ + 3.55, 4, 2.5, 0.2, { side: VIL_TILES.coals, kind: 'unlit', shade: 1.25 });
  b.cone('env', forgeX + 2, gy + 5.5, forgeZ - 1, 1.6, 1.1, 8, 6, ENV_TILES.mossAshlar, undefined, 0.85);
  // Anvil in front of forge
  const anvilX = forgeX - 8, anvilZ = forgeZ + 4;
  b.box('env', anvilX, gy, anvilZ, 2.4, 1.4, 2.4, { side: ENV_TILES.slab, shade: 0.8 });
  b.box('env', anvilX, gy + 1.4, anvilZ, 3.0, 1.1, 1.3, { side: ENV_TILES.grateB, shade: 1.15 });
  cb.addBox(forgeX, forgeZ, 4.7, 3.7);
  cb.addCircle(anvilX, anvilZ, 1.5);
  cb.addFlame(forgeX - 1, gy + 2.0, forgeZ + 4.1, 3.0);
  reserved.push({ x: forgeX - 4, z: forgeZ + 4, r: 11 });

  // Parametric cottages along side plots (never on roads, landmarks, plaza, or forge)
  const candidates: Array<[number, number, number]> = [];
  for (const side of [-1, 1]) {
    for (const cz of [-half + 52, -half + 78, 34, 56]) {
      for (const lane of [0, 1]) {
        const cx = side * (26 + lane * 18 + (rand() - 0.5) * 3);
        const czj = cz + (rand() - 0.5) * 5;
        candidates.push([cx, czj, side < 0 ? Math.PI / 2 : -Math.PI / 2]); // doors face main street
      }
    }
  }
  // Shuffle candidates deterministically
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const maxHouses = town.type === 'capital' ? 12 : town.population >= 15000 ? 9 : town.population >= 6000 ? 7 : 5;
  let placedHouses = 0;
  const placedPlots: Array<{ x: number; z: number; r: number }> = [];
  for (const [cx, cz, yaw] of candidates) {
    if (placedHouses >= maxHouses) break;
    const hw = 5.2, hd = 6.2;
    const wxHalf = Math.abs(Math.sin(yaw)) > 0.5 ? hd : hw;
    const wzHalf = Math.abs(Math.sin(yaw)) > 0.5 ? hw : hd;
    if (Math.abs(cx) - wxHalf < 14) continue; // keep main street clear
    if (Math.abs(cz - 6) - wzHalf < 11) continue; // keep cross street clear
    if (Math.abs(cx) + wxHalf > half - 7 || Math.abs(cz) + wzHalf > half - 7) continue;
    let bad = false;
    for (const r of reserved) {
      if (Math.hypot(cx - r.x, cz - r.z) < r.r + Math.max(wxHalf, wzHalf) + 1.5) { bad = true; break; }
    }
    for (const p of placedPlots) {
      if (Math.hypot(cx - p.x, cz - p.z) < p.r + Math.max(wxHalf, wzHalf) + 2) { bad = true; break; }
    }
    if (bad) continue;
    const w = 8.5 + rand() * 3, d = 9.5 + rand() * 3.5;
    const wallH2 = 6.5 + rand() * 3, roofH2 = 4.5 + rand() * 2.5;
    const roofTile = town.region === 'Ashen Marches'
      ? VIL_TILES.stoneRoof
      : town.region === 'Thornwood' || town.type === 'hearth town' || town.type === 'forest village'
        ? (rand() < 0.6 ? VIL_TILES.thatch : VIL_TILES.slate)
        : rand() < 0.8 ? VIL_TILES.slate : VIL_TILES.slateDark;
    buildCottage(b, cb, cx, cz, gy, w, d, wallH2, roofH2, yaw, { roofTile, lit: rand() < 0.85 });
    placedPlots.push({ x: cx, z: cz, r: 7.5 });
    placedHouses++;
  }

  // Special sea / lake features
  const ships: Array<{ group: THREE.Group; baseY: number; phase: number }> = [];
  let waterY = -4;
  if (isPort) {
    // Western harbour water & wooden piers (west of seawall x = -half)
    waterY = -3.2;
    const waterMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(320, 620),
      new THREE.MeshBasicMaterial({ map: assets.textures.ow_atlas, color: 0x5f8096 }),
    );
    // Tile UVs from waterShallow cell (row 1, col 1)
    const uv = waterMesh.geometry.attributes.uv.array as Float32Array;
    for (let i = 0; i < uv.length; i += 2) {
      // stretch tile across large surface using repeat-like UV inside cell via 16x16 sub-tiles? Use colour tinted plane below & textured grid:
      void i;
    }
    waterMesh.rotation.x = -Math.PI / 2;
    waterMesh.position.set(-half - 160 - 2, waterY, 0);
    root.add(waterMesh);

    // Textured dock deck planks extending from west quay over water
    for (const dz of [-26, 4, 34]) {
      b.box('env', -half - 22, waterY, dz, 40, 3.4, 9, { side: VIL_TILES.planks, top: VIL_TILES.planks, shade: 1.0, shadeBottom: 0.85 });
      // Bollards along pier edge
      for (const px of [-half - 8, -half - 24, -half - 38]) {
        b.box('env', px, waterY + 3.4, dz + 4, 0.8, 1.4, 0.8, { side: ENV_TILES.woodB, shade: 0.9 });
      }
      // Moored PS1 cog ships
      const ship = createHarborShip(town.id === 'hollow-quay' && dz === 4 ? 1.15 : 0.95, town.id === 'hollow-quay' && dz === 4);
      ship.position.set(-half - 18, waterY - 0.6, dz - 9);
      ship.rotation.y = Math.PI / 2;
      root.add(ship);
      ships.push({ group: ship, baseY: waterY - 0.6, phase: dz * 0.3 });
    }
    if (town.id === 'hollow-quay') {
      interactables.push({
        id: 'lore_crewless_cog',
        type: 'lore',
        x: -half - 12, y: gy, z: 14,
        radius: 10,
        label: 'INSPECT THE CREWLESS BERTH',
        loreTitle: 'The Nightscale Counting-House & Crewless Berth',
        loreLines: [
          'At the turn of Duskmoon, Year 412, a crewless ship came in at this berth bearing a black scale.',
          'The quay where manifests come in blank. The Far Lantern brought from Aurenhold by the envoy Avran was lodged at the Hollow Quay on the last night of Stillmoon.',
          'The counting-house vault below holds what customs could not weigh.',
        ],
      });
    }
  }

  // The Lamp Shore: 43 Veil lamps floating on the lake north-west of the shrine
  if (isVelmoraLike) {
    // Small sacred pond / shore basin beside Lamp Shore with 43 clay Veil lamps
    const basinX = -half + 20, basinZ = -6;
    b.box('ow', basinX, gy - 0.1, basinZ, 22, 0.3, 40, { side: OW_TILES.waterDeep, top: OW_TILES.waterShallow, shade: 0.85 });
    for (let k = 0; k < 43; k++) {
      const col = k % 7, row = Math.floor(k / 7);
      const lx = basinX - 9 + col * 3 + (k % 3) * 0.4;
      const lz = basinZ - 16 + row * 5.5 + (col % 2) * 1.2;
      b.box('village', lx, gy + 0.15, lz, 0.9, 1.1, 0.9, { side: VIL_TILES.litWindow, kind: 'unlit', shade: 1.3 });
      if (k % 6 === 0) cb.addFlame(lx, gy + 1.2, lz, 1.6);
    }
  }

  // NPCs: Lamp-Keeper, Warden, Merchant, Smith, Priest/Innkeeper (+ special canonical figures)
  placeNpc(assets, root, npcs, interactables, heightAt, {
    role: 'lampkeeper',
    name: town.id === 'lamp-shore' ? 'Maren the Lampwright' : undefined,
    npcKey: town.id === 'lamp-shore' ? 'maren' : undefined,
    townId: town.id,
    x: flX + 5.2, z: flZ + 3.5,
    facing: Math.PI * 0.75,
  });
  placeNpc(assets, root, npcs, interactables, heightAt, {
    role: 'warden',
    name: town.id === 'thornwatch' ? 'Warden Cassa' : undefined,
    npcKey: town.id === 'thornwatch' ? 'cassa' : undefined,
    townId: town.id,
    x: -14, z: half - 13,
    facing: Math.PI * 0.3,
  });
  // Merchant stands behind stall 0 (stall 0 is at (26, -6) with yaw -PI/2 facing west toward plaza -> merchant east of counter)
  placeNpc(assets, root, npcs, interactables, heightAt, {
    role: 'merchant',
    townId: town.id,
    x: 30, z: -6,
    facing: -Math.PI / 2,
  });
  // Smith by the forge anvil
  placeNpc(assets, root, npcs, interactables, heightAt, {
    role: 'smith',
    name: town.id === 'highcrag' || town.id === 'ironhold' ? 'Thane Borin Stonehand' : undefined,
    npcKey: town.id === 'highcrag' || town.id === 'ironhold' ? 'borin' : undefined,
    townId: town.id,
    x: anvilX - 2.8, z: anvilZ + 1.2,
    facing: -Math.PI / 2,
  });
  // Fifth NPC: Priest in sanctum/faith towns, Innkeeper in towns with named inns
  const hasPriest = ['capital', 'stronghold', 'shrine', 'hearth town', 'forest settlement'].includes(town.type);
  if (hasPriest) {
    placeNpc(assets, root, npcs, interactables, heightAt, {
      role: 'priest',
      name: town.id === 'alderhelm' ? 'High Matron Elira' : undefined,
      npcKey: town.id === 'alderhelm' ? 'elira' : undefined,
      title: town.id === 'alderhelm' ? 'High Matron of the Sanctum of Light' : 'Priest of the Sanctum',
      townId: town.id,
      x: 10, z: -half + 44,
      facing: 0,
    });
  } else {
    placeNpc(assets, root, npcs, interactables, heightAt, {
      role: 'innkeeper',
      title: 'Inn-Keeper',
      name: town.id === 'hollow-quay' ? 'Kerrin of the Quays' : undefined,
      npcKey: town.id === 'hollow-quay' ? 'kerrin' : undefined,
      townId: town.id,
      x: -24, z: 12,
      facing: Math.PI * 0.5,
    });
  }
  // Sixth NPC in Alderhelm: Archmage Vell near the Spire of the Circle
  if (town.id === 'alderhelm') {
    placeNpc(assets, root, npcs, interactables, heightAt, {
      role: 'lampkeeper',
      name: 'Archmage Vell',
      title: 'Archmage of the Circle of the Spheres',
      npcKey: 'vell',
      texKey: 'npc_priest',
      townId: town.id,
      x: -16, z: -half + 42,
      facing: 0.4,
    });
  }

  // Canonical town relic chests: Hearthstone of Hesta (Ravensbridge) and Roll of Nine Hearths (Hearthcross)
  if (town.id === 'ravensbridge' || town.id === 'hearthcross') {
    const itemId = town.id === 'ravensbridge' ? 'hearthstone-hesta' : 'roll-of-nine-hearths';
    const cxRel = -36, czRel = 6;
    const { group, lid } = createChestMesh(assets);
    group.position.set(cxRel, 0, czRel);
    root.add(group);
    cb.addCircle(cxRel, czRel, 1.3);
    interactables.push({
      id: `town_relic_${town.id}`,
      type: 'chest',
      x: cxRel, y: 0, z: czRel,
      radius: 7,
      label: town.id === 'ravensbridge' ? 'OPEN HEARTH OF HESTA RELIQUARY' : 'OPEN THE HEARTH ROLL CHEST',
      itemId,
      mesh: lid,
    });
  }

  const propsGroup = b.build(assets.textures);
  root.add(propsGroup);

  const mapMarkers: NonNullable<BuiltZone['mapMarkers']> = [
    { x: flX, z: flZ, label: 'FAR LANTERN', kind: 'lantern' },
    { x: 0, z: half - 4, label: 'SOUTH GATE (EXIT)', kind: 'exit' },
    { x: forgeX, z: forgeZ, label: 'SMITHY', kind: 'npc' },
  ];
  for (const m of interactables) {
    if (m.type === 'enter') mapMarkers.push({ x: m.x, z: m.z, label: m.label, kind: 'chest' });
  }

  // Local fog palette (towns keep atmospheric PS1 Grey Wind mist, slightly warmer in Crownlands)
  const isMourn = town.region === 'Mournlands';
  const fogHex = isMourn ? 0x262430 : town.region === 'Thornwood' ? 0x1b2a25 : 0x222833;

  // Spawn point places player just inside the South Gate facing north along the main street.

  return {
    id: `town:${town.id}`,
    kind: 'town',
    name: town.name,
    subtitle: `${town.region.toUpperCase()} · ${town.type.toUpperCase()}`,
    region: town.region,
    root,
    collision,
    interactables,
    npcs,
    spawns,
    heightAt,
    fogHex,
    fogNear: 55,
    fogFar: isCapital ? 205 : 185,
    ambientColor: 0xa8b2c4,
    ambientIntensity: 1.15,
    sunColor: 0xffd7a8,
    sunIntensity: 0.55,
    bounds: { minX: -half + 3.5, maxX: half - 3.5, minZ: -half + 3.5, maxZ: half - 4 },
    spawnPoint: { x: 0, z: half - 16, facing: Math.PI },
    flameSpots,
    mapMarkers,
    town,
    extraUpdate: (_dt, time) => {
      for (const s of ships) {
        s.group.position.y = s.baseY + Math.sin(time * 1.1 + s.phase) * 0.32;
        s.group.rotation.z = Math.sin(time * 0.8 + s.phase) * 0.025;
      }
    },
  };
}

export function townArrivalOnOverworld(townId: string): { x: number; z: number; facing: number } {
  const m = ALL_MARKERS.find((mk) => mk.zoneId === `town:${townId}`);
  if (m) return { x: m.worldX, z: m.worldZ + 38, facing: 0 };
  return { x: 0, z: 60, facing: 0 };
}

export function regionTownCount(): number {
  return Object.keys(TOWN_BY_ID).length - 1;
}

export function threatStars(n: number): string {
  return skulls(n);
}
