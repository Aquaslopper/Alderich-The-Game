import * as THREE from 'three';
import { BuiltZone, Interactable, EnemySpawnDef } from './zones';
import { CollisionWorld } from './collision';
import { BatchSet, ENV_TILES, OW_TILES, VIL_TILES, Tile } from './meshBatcher';
import { buildFarLanternShrine } from './props';
import { createChestMesh } from './props';
import { FxManager } from './sprites';
import { PS1Assets } from './ps1Renderer';
import { Ruin } from '../data/lore';

const CELL = 6;
const WALL_H = 13;

type ThemeKey = 'cave' | 'flooded' | 'rootbarrow' | 'crypt' | 'vault' | 'tidecave' | 'mourn';

const THEME_BY_RUIN: Record<string, ThemeKey> = {
  'embervein-deep-seal': 'cave',
  'sunken-bell-depths': 'flooded',
  'eastern-ford': 'rootbarrow',
  'barrowgate-last-gate': 'crypt',
  'spire-third-drawer': 'vault',
  'hollow-quay-berth': 'tidecave',
  'velmora-mournstone-vault': 'mourn',
};

const LOOT_TABLE: Record<string, Array<{ itemId?: string; coins?: number }>> = {
  'spire-third-drawer': [{ itemId: 'amulet-solvar' }, { itemId: 'tome-first-circle' }],
  'embervein-deep-seal': [{ itemId: 'boots-traveler' }, { itemId: 'rune-of-aldur' }],
  'sunken-bell-depths': [{ itemId: 'brams-lantern' }, { itemId: 'sunken-bell' }],
  'hollow-quay-berth': [{ itemId: 'sea-lords-sextant' }, { itemId: 'far-lantern' }],
  'eastern-ford': [{ itemId: 'wardens-horn' }, { itemId: 'snapped-bow' }],
  'barrowgate-last-gate': [{ itemId: 'cartographers-compass' }, { itemId: 'sunblade' }],
  'velmora-mournstone-vault': [{ coins: 130 }, { coins: 170 }],
};

interface Room {
  index: number;
  gx: number; gz: number;     // cell coords of center
  hw: number; hd: number;     // half-extents in cells
  role: 'entrance' | 'hall' | 'treasure' | 'ante' | 'boss';
}

export function dungeonEntryOnOverworld(ruinId: string, markers: Array<{ zoneId: string; worldX: number; worldZ: number }>): { x: number; z: number; facing: number } {
  const m = markers.find((mk) => mk.zoneId === `dungeon:${ruinId}`);
  if (m) return { x: m.worldX, z: m.worldZ + 38, facing: 0 };
  return { x: 0, z: 60, facing: 0 };
}

export function buildDungeon(ruin: Ruin, assets: PS1Assets, _fx: FxManager): BuiltZone {
  void _fx;
  const theme = THEME_BY_RUIN[ruin.id] || 'crypt';
  const isVelmora = ruin.id === 'velmora-mournstone-vault';
  const isCave = theme === 'cave' || theme === 'tidecave';

  const GW = 48;
  const GH = isVelmora ? 140 : 104;
  const walk = new Uint8Array(GW * GH);
  const at = (gx: number, gz: number) => (gx >= 0 && gx < GW && gz >= 0 && gz < GH ? walk[gz * GW + gx] : 0);
  const carveRect = (gx: number, gz: number, hw: number, hd: number) => {
    for (let z = gz - hd; z <= gz + hd; z++) {
      for (let x = gx - hw; x <= gx + hw; x++) {
        if (x >= 1 && x < GW - 1 && z >= 1 && z < GH - 1) walk[z * GW + x] = 1;
      }
    }
  };

  const rooms: Room[] = [];
  if (isVelmora) {
    const specs: Array<[number, number, number, number, Room['role']]> = [
      [13, 10, 4, 4, 'entrance'],
      [32, 28, 4, 4, 'hall'],
      [14, 46, 4, 4, 'hall'],
      [32, 64, 4, 4, 'hall'],
      [14, 82, 4, 4, 'hall'],
      [30, 100, 5, 4, 'ante'],
      [24, 126, 7, 8, 'boss'],
    ];
    specs.forEach(([gx, gz, hw, hd, role], index) => rooms.push({ index, gx, gz, hw, hd, role }));
  } else {
    const specs: Array<[number, number, number, number, Room['role']]> = [
      [13, 10, 4, 4, 'entrance'],
      [32, 29, 4, 4, 'hall'],
      [14, 48, 4, 4, 'hall'],
      [32, 67, 4, 4, 'hall'],
      [13, 86, 5, 4, 'treasure'],
    ];
    specs.forEach(([gx, gz, hw, hd, role], index) => rooms.push({ index, gx, gz, hw, hd, role }));
  }

  for (const r of rooms) carveRect(r.gx, r.gz, r.hw, r.hd);

  // L-shaped corridors of half-width 1 cell (3 cells = 18 units wide) connecting consecutive rooms.
  for (let i = 0; i < rooms.length - 1; i++) {
    const a = rooms[i], b = rooms[i + 1];
    const zStart = a.gz + a.hd - 1;
    const zEnd = b.gz - b.hd + 1;
    const midZ = Math.floor((zStart + zEnd) / 2) + (i % 2 === 0 ? 2 : -2);
    // Explicit cell loop for corridor segments for crisp connectivity:
    for (let z = Math.min(zStart, midZ); z <= Math.max(zStart, midZ); z++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (a.gx + dx >= 1 && a.gx + dx < GW - 1) walk[z * GW + (a.gx + dx)] = 1;
      }
    }
    for (let x = Math.min(a.gx, b.gx); x <= Math.max(a.gx, b.gx); x++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (midZ + dz >= 1 && midZ + dz < GH - 1) walk[(midZ + dz) * GW + x] = 1;
      }
    }
    for (let z = Math.min(midZ, zEnd); z <= Math.max(midZ, zEnd); z++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (b.gx + dx >= 1 && b.gx + dx < GW - 1) walk[z * GW + (b.gx + dx)] = 1;
      }
    }
  }

  // Small side alcove off Room 1 holding the bonus lever-guarded hoard
  const r1 = rooms[1];
  const alcoveGx = r1.gx - r1.hw - 3;
  carveRect(alcoveGx, r1.gz, 1, 1);
  // Corridor link from room 1 into alcove
  for (let x = alcoveGx - 1; x <= r1.gx - r1.hw; x++) {
    for (let z = r1.gz - 1; z <= r1.gz + 1; z++) walk[z * GW + x] = 1;
  }

  const canStandCell = (gx: number, gz: number) => at(gx, gz) === 1;
  let leverInter: Interactable | undefined;
  // Gate line in grid cells between room 1 and alcove:
  const gateCellX = r1.gx - r1.hw - 1;
  const gateZMin = r1.gz - 1, gateZMax = r1.gz + 1;

  const canStand = (x: number, z: number, radius = 0.95): boolean => {
    const checks: Array<[number, number]> = [
      [x, z], [x + radius, z], [x - radius, z], [x, z + radius], [x, z - radius],
    ];
    for (const [px, pz] of checks) {
      const gx = Math.floor(px / CELL), gz = Math.floor(pz / CELL);
      if (!canStandCell(gx, gz)) return false;
      if (leverInter && !leverInter.opened && gx === gateCellX && gz >= gateZMin && gz <= gateZMax) return false;
    }
    return true;
  };

  const root = new THREE.Group();
  const collision = new CollisionWorld();
  const interactables: Interactable[] = [];
  const spawns: EnemySpawnDef[] = [];
  const flameSpots: NonNullable<BuiltZone['flameSpots']> = [];
  const heightAt = () => 0;

  const cb = {
    addCircle: (x: number, z: number, r: number) => collision.addCircle(x, z, r),
    addBox: (cx: number, cz: number, hw: number, hd: number) => collision.addBox(cx, cz, hw, hd),
    addFlame: (x: number, y: number, z: number, size = 2.4, tintHex?: number) => { flameSpots.push({ x, y, z, size, tintHex }); },
  };

  const b = new BatchSet();

  // Palette choices per theme (PS1 15-bit textures from repo env & overworld atlases)
  let wallTile: Tile = ENV_TILES.mossAshlar;
  let wallAlt: Tile = ENV_TILES.ashlarA;
  let wallAtlas = 'env';
  let floorTile: Tile = ENV_TILES.flagA;
  let floorAlt: Tile = ENV_TILES.flagB;
  let ceilTile: Tile = ENV_TILES.slab;
  let flameTint: number | undefined;
  if (isCave) {
    wallAtlas = 'ow';
    wallTile = theme === 'cave' ? OW_TILES.rockA : OW_TILES.rockB;
    wallAlt = OW_TILES.rockB;
    floorTile = theme === 'cave' ? OW_TILES.roadC : OW_TILES.shore;
    floorAlt = OW_TILES.rockA;
    ceilTile = OW_TILES.rockA;
  } else if (theme === 'mourn') {
    wallTile = ENV_TILES.mossAshlar;
    wallAlt = ENV_TILES.ashlarA;
    floorTile = ENV_TILES.flagB;
    floorAlt = ENV_TILES.cobble;
    flameTint = 0x8fffc8; // ghostly grey-green soul fire in Velmora!
  } else if (theme === 'rootbarrow') {
    wallTile = ENV_TILES.mossAshlar;
    floorTile = VIL_TILES.dirt;
    floorAlt = ENV_TILES.cobble;
  }

  // Floor, ceiling & wall quads along walkable cells
  for (let gz = 1; gz < GH - 1; gz++) {
    for (let gx = 1; gx < GW - 1; gx++) {
      if (!at(gx, gz)) continue;
      const x0 = gx * CELL, x1 = x0 + CELL, z0 = gz * CELL, z1 = z0 + CELL;
      const v = ((gx * 17 + gz * 31) % 7) / 7;
      const fTile = v < 0.6 ? floorTile : floorAlt;
      const fAtlas = fTile === VIL_TILES.dirt ? 'village' : (isCave ? wallAtlas : 'env');
      b.quad(fAtlas, [x0, 0, z0], [x0, 0, z1], [x1, 0, z1], [x1, 0, z0], fTile, 1.05, 1.05, 'lit');
      // Ceiling at WALL_H
      const cAtlas = isCave ? 'ow' : 'env';
      b.quad(cAtlas, [x0, WALL_H, z0], [x1, WALL_H, z0], [x1, WALL_H, z1], [x0, WALL_H, z1], ceilTile, 0.62, 0.62, 'lit');

      // Walls on boundaries between walkable cell and solid neighbour
      // West (-x neighbor solid): quad along x = x0
      if (!at(gx - 1, gz)) {
        b.quad(wallAtlas, [x0, WALL_H, z1], [x0, WALL_H, z0], [x0, 0, z0], [x0, 0, z1], wallTile, 1.0, 0.55, 'lit');
      }
      // East (+x neighbor solid): quad along x = x1
      if (!at(gx + 1, gz)) {
        b.quad(wallAtlas, [x1, WALL_H, z0], [x1, WALL_H, z1], [x1, 0, z1], [x1, 0, z0], wallTile, 0.95, 0.55, 'lit');
      }
      // North (-z neighbor solid): quad along z = z0
      if (!at(gx, gz - 1)) {
        b.quad(wallAtlas, [x0, WALL_H, z0], [x1, WALL_H, z0], [x1, 0, z0], [x0, 0, z0], wallTile, 1.02, 0.55, 'lit');
      }
      // South (+z neighbor solid): quad along z = z1
      if (!at(gx, gz + 1)) {
        b.quad(wallAtlas, [x1, WALL_H, z1], [x0, WALL_H, z1], [x0, 0, z1], [x1, 0, z1], wallAlt, 0.96, 0.55, 'lit');
      }
    }
  }

  // Torch sconces along corridors & rooms so pooled PointLights bathe crypts in flickering light
  for (let gz = 3; gz < GH - 3; gz += 4) {
    for (let gx = 3; gx < GW - 3; gx += 5) {
      if (!at(gx, gz)) continue;
      // Place sconce on an adjacent solid wall cell edge
      let sx = 0, sz = 0, found = false;
      if (!at(gx - 1, gz)) { sx = gx * CELL + 0.5; sz = (gz + 0.5) * CELL; found = true; }
      else if (!at(gx + 1, gz)) { sx = (gx + 1) * CELL - 0.5; sz = (gz + 0.5) * CELL; found = true; }
      if (found && !isBossArenaCell(gx, gz, rooms)) {
        b.box('env', sx, 5.2, sz, 0.7, 2.2, 0.7, { side: ENV_TILES.grateA, shade: 0.85 });
        cb.addFlame(sx, 7.2, sz, 3.1, flameTint);
      }
    }
  }

  // Room dressing: pillars, arches, braziers, stalagmites, sarcophagi, rune lore altars & chests
  for (const r of rooms) {
    const cx = (r.gx + 0.5) * CELL, cz = (r.gz + 0.5) * CELL;
    const rw = (r.hw * 2 + 1) * CELL, rd = (r.hd * 2 + 1) * CELL;

    if (r.role !== 'boss' && r.role !== 'entrance' && r.role !== 'ante') {
      // Four stone pillars or stalagmites framing combat arena (keeps center clear)
      const offX = Math.max(CELL * 2.2, r.hw * CELL * 0.52);
      const offZ = Math.max(CELL * 2.2, r.hd * CELL * 0.52);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const px = cx + sx * offX, pz = cz + sz * offZ;
          if (isCave) {
            b.cone(wallAtlas, px, 0, pz, 2.2, 0.35, WALL_H - 0.5, 6, wallTile, undefined, 0.95);
          } else {
            b.box('env', px, 0, pz, 3.4, 1.0, 3.4, { side: ENV_TILES.slab, shade: 0.9 });
            b.box('env', px, 1.0, pz, 2.3, WALL_H - 2.5, 2.3, { side: ENV_TILES.mossAshlar, shade: 1.0, shadeBottom: 0.75 });
            b.box('env', px, WALL_H - 1.5, pz, 3.4, 1.5, 3.4, { side: ENV_TILES.ashlarA, shade: 1.05 });
          }
          collision.addCircle(px, pz, isCave ? 2.0 : 1.7);
        }
      }
      // Stone sarcophagi or crates along back walls
      if (!isCave) {
        b.box('env', cx - rw * 0.32, 0, cz - rd * 0.36, 3.0, 1.8, 5.4, { side: ENV_TILES.slab, top: ENV_TILES.ashlarB, shade: 1.0, shadeBottom: 0.8 });
        cb.addBox(cx - rw * 0.32, cz - rd * 0.36, 1.6, 2.8);
      } else {
        b.box('village', cx + rw * 0.34, 0, cz - rd * 0.34, 2.6, 2.4, 2.6, { side: VIL_TILES.planks, yaw: 0.2, shade: 0.9 });
        b.cone('env', cx + rw * 0.34, 0, cz - rd * 0.34 + 2.8, 1.2, 1.0, 2.6, 8, ENV_TILES.woodB, ENV_TILES.woodA, 0.9);
      }
    }

    // Room braziers (two flaming bowls per hall for dramatic warm pools of light)
    if (r.role !== 'entrance') {
      for (const sx of [-1, 1]) {
        const bx = cx + sx * Math.min(rw * 0.36, 22);
        const bz = cz + rd * 0.28;
        b.cone('env', bx, 0, bz, 1.5, 1.0, 3.0, 6, ENV_TILES.slab, ENV_TILES.ashlarB, 0.9);
        cb.addCircle(bx, bz, 1.4);
        cb.addFlame(bx, 3.1, bz, 4.2, flameTint);
      }
    }
  }

  // Entrance room: Far Lantern checkpoint shrine + exit arch + lore stele from ruins.json
  const r0 = rooms[0];
  const entX = (r0.gx + 0.5) * CELL, entZ = (r0.gz + 0.5) * CELL;
  const spawnX = entX, spawnZ = entZ;
  buildFarLanternShrine(b, cb, entX - 14, 0, entZ - 6);
  interactables.push({
    id: `dungeon_lantern_${ruin.id}`,
    type: 'lantern',
    x: entX - 14, y: 0, z: entZ - 2,
    radius: 10,
    label: 'REST AT FAR LANTERN',
    loreTitle: 'Far Lantern of the Descent',
  });
  // Exit arch at south of entrance room
  b.box('env', entX, 0, entZ - r0.hd * CELL + 0.8, 10, 11, 1.2, { side: ENV_TILES.archA, shade: 0.85 });
  interactables.push({
    id: `exit_dungeon_${ruin.id}`,
    type: 'exit',
    x: entX, y: 0, z: entZ - r0.hd * CELL + 3.5,
    radius: 10,
    label: 'RETURN TO THE OVERWORLD',
    targetZone: 'overworld',
  });
  // Lore stele right beside spawn so players can read canonical access/price
  b.box('env', entX + 11, 0, entZ - 5, 2.8, 6, 1.8, { side: ENV_TILES.crossRelief, shade: 1.05 });
  collision.addCircle(entX + 11, entZ - 5, 1.8);
  interactables.push({
    id: `ruin_stele_${ruin.id}`,
    type: 'lore',
    x: entX + 11, y: 0, z: entZ - 2.5,
    radius: 8,
    label: 'READ THE BOUND INSCRIPTION',
    loreTitle: `${ruin.name} · ${ruin.threatLabel}`,
    loreLines: [
      ruin.description,
      `Defence: ${ruin.defence}.`,
      `Access: ${ruin.access}.`,
      `The Price: ${ruin.price}`,
    ],
  });

  // Lever-gated side hoard alcove at Room 1
  const alcoveX = (alcoveGx + 0.5) * CELL;
  const alcoveZ = (r1.gz + 0.5) * CELL;
  // Raised iron portcullis mesh that drops/holds at gate unless pulled
  const portGroup = new THREE.Group();
  const portMat = new THREE.MeshBasicMaterial({ color: 0x6e6862 });
  for (let k = -5; k <= 5; k++) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.35, 11, 0.35), portMat);
    bar.position.set(0, 5.5, k * 1.05);
    portGroup.add(bar);
  }
  portGroup.position.set((gateCellX + 0.5) * CELL, 0, alcoveZ);
  root.add(portGroup);
  // Lever handle on room side of gate
  const leverMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 3.2, 0.5), new THREE.MeshBasicMaterial({ color: 0xbca060 }));
  leverMesh.position.set((gateCellX + 2.1) * CELL, 1.8, alcoveZ + 2.5);
  root.add(leverMesh);
  leverInter = {
    id: `lever_${ruin.id}`,
    type: 'lever',
    x: leverMesh.position.x, y: 0, z: leverMesh.position.z,
    radius: 5,
    label: 'PULL THE IRON LEVER',
    mesh: portGroup,
    loreTitle: 'Portcullis Winch',
  };
  interactables.push(leverInter);
  // Bonus chest inside alcove (coins)
  addChest(root, interactables, cb, assets, alcoveX, alcoveZ, undefined, undefined, 75, `bonus_chest_${ruin.id}`);

  // Two signature artifact/coin chests: Room 2 mid-hall & deepest relic sanctum
  const loot = LOOT_TABLE[ruin.id] || [{ coins: 80 }, { coins: 120 }];
  const midRoom = isVelmora ? rooms[2] : rooms[2];
  const deepRoom = isVelmora ? rooms[4] : rooms[4];
  const mcx = (midRoom.gx + 0.5) * CELL, mcz = (midRoom.gz + 0.5) * CELL - 8;
  const dcx = (deepRoom.gx + 0.5) * CELL;

  // Put chests on stone daises off-center so pillars never sit on them
  const chestAX = mcx - 10, chestAZ = mcz - 6;
  const chestBX = dcx, chestBZ = deepRoom.gz * CELL - 12;
  addChest(root, interactables, cb, assets, chestAX, chestAZ, loot[0].itemId, undefined, loot[0].coins, `chestA_${ruin.id}`);
  addChest(root, interactables, cb, assets, chestBX, chestBZ, loot[1].itemId, undefined, loot[1].coins, `chestB_${ruin.id}`);
  // Decorative treasure dais under chest B + rune altar glow
  b.box('env', chestBX, 0, chestBZ, 6, 0.25, 6, { side: ENV_TILES.ashlarA, top: ENV_TILES.slab, shade: 1.1 });
  b.box('village', chestBX + 5, 0.2, chestBZ, 1.2, 1.2, 1.2, { side: VIL_TILES.litWindow, kind: 'unlit', shade: 1.2 });

  // Glowing Rune Altar with lore from `ruins.json` in Room 3 (or Antechamber lore in Velmora)
  const loreRoom = isVelmora ? rooms[5] : rooms[3];
  const lx = (loreRoom.gx + 0.5) * CELL, lz = (loreRoom.gz + 0.5) * CELL;
  b.box('env', lx, 0, lz, 4.4, 2.6, 2.6, { side: ENV_TILES.slab, shade: 1.05 });
  b.box('env', lx, 2.6, lz, 3.8, 0.35, 2.0, { side: ENV_TILES.archB, shade: 1.2 });
  b.box('village', lx, 2.95, lz, 1.4, 0.7, 1.0, { side: VIL_TILES.litWindow, kind: 'unlit', shade: 1.1 });
  collision.addBox(lx, lz, 2.4, 1.5);
  interactables.push({
    id: `rune_altar_${ruin.id}`,
    type: 'lore',
    x: lx, y: 0, z: lz + 3,
    radius: 8,
    label: 'READ THE RUNE ALTAR',
    loreTitle: `${ruin.name}`,
    loreLines: [
      `Access: ${ruin.access}.`,
      `Defence: ${ruin.defence}.`,
      `Price of entry: ${ruin.price}`,
      ruin.threatLabel.includes('Kingdom-ending')
        ? 'The grey gem is buried with the Crown that was lost in the Lich Wars. Do not touch the Mournstone.'
        : `Threat rated ${ruin.threat} of 5 on the crowns-of-bone scale.`,
    ],
  });

  // Antechamber in Velmora has its own Far Lantern right before the Fog Gate!
  let fogGatePos: { x: number; z: number } | undefined;
  let bossSpawn: { x: number; z: number } | undefined;
  let mournstonePos: { x: number; z: number } | undefined;

  if (isVelmora) {
    const ante = rooms[rooms.length - 2];
    const ax = (ante.gx + 0.5) * CELL, az = (ante.gz + 0.5) * CELL;
    buildFarLanternShrine(b, cb, ax + 11, 0, az + 5);
    interactables.push({
      id: 'velmora_ante_lantern',
      type: 'lantern',
      x: ax + 11, y: 0, z: az + 9,
      radius: 10,
      label: 'REST AT FAR LANTERN',
      loreTitle: 'Last Lantern Before Velmora',
    });

    // Fog Gate at north entrance to Boss Room (rooms[last]).
    // Corridors approach from north (-Z, smaller z); arena deep end is south (+Z, larger z).
    const br = rooms[rooms.length - 1];
    const bgx = br.gx, bgTopCellZ = br.gz - br.hd; // 118
    const arenaNorthZ = bgTopCellZ * CELL;          // 708 (north edge of arena cells)
    const arenaSouthZ = (br.gz + br.hd) * CELL;     // 804 (southernmost walkable centre)
    const fgX = (bgx + 0.5) * CELL;
    const fgZ = arenaNorthZ + 2;

    fogGatePos = { x: fgX, z: fgZ };

    const mistGeo = new THREE.PlaneGeometry(16, WALL_H - 1);
    const mistMat = new THREE.MeshBasicMaterial({
      color: 0x8c96a8,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mistMesh = new THREE.Mesh(mistGeo, mistMat);
    mistMesh.position.set(fgX, (WALL_H - 1) * 0.5, arenaNorthZ + 0.5);
    root.add(mistMesh);

    interactables.push({
      id: 'velmora_fog_gate',
      type: 'fog_gate',
      x: fgX, y: 0, z: fgZ - 6,   // just outside the gate in the corridor
      radius: 11,
      label: 'CROSS THE FOG GATE · VELMORA',
      mesh: mistMesh,
    });

    const arenaCx = (br.gx + 0.5) * CELL;
    const arenaMidZ = (br.gz + 0.5) * CELL;
    bossSpawn = { x: arenaCx, z: arenaSouthZ - 24 };  // ~776: far half of arena facing entrance
    mournstonePos = { x: arenaCx, z: arenaSouthZ - 2 }; // far south dais

    b.box('env', arenaCx, 0, arenaSouthZ - 1, 22, 0.4, 14, { side: ENV_TILES.slab, top: ENV_TILES.mossAshlar, shade: 1.05 });
    b.box('env', arenaCx, 0.4, mournstonePos.z - 2, 4.4, 3.0, 4.0, { side: ENV_TILES.ashlarA, top: ENV_TILES.slab, shade: 1.1 });
    collision.addCircle(arenaCx, mournstonePos.z - 2, 2.3);
    const gemGeo = new THREE.OctahedronGeometry(1.7, 0);
    const gemMat = new THREE.MeshBasicMaterial({ color: 0x9ba3a6 });
    const gemMesh = new THREE.Mesh(gemGeo, gemMat);
    gemMesh.position.set(arenaCx, 5.5, mournstonePos.z - 2);
    root.add(gemMesh);

    interactables.push({
      id: 'mournstone_altar',
      type: 'mournstone',
      x: arenaCx, y: 0, z: arenaSouthZ - 10,
      radius: 12,
      label: 'CLAIM THE IRON CROWN',
      mesh: gemMesh,
      loreTitle: 'The Iron Crown & The Mournstone',
    });

    // Extra pillars around boss cathedral (outside inner fighting ring)
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const px = arenaCx + Math.cos(a) * (br.hw * CELL - 8);
      const pz = arenaMidZ + Math.sin(a) * (br.hd * CELL - 10);
      b.box('env', px, 0, pz, 3.6, WALL_H - 1, 3.6, { side: ENV_TILES.ashlarA, shade: 0.95, shadeBottom: 0.65 });
      collision.addCircle(px, pz, 2.2);
    }
  }

  // Enemy spawns per theme & room (monsters.json archetypes mapped to sprites/hounds)
  const spawnPools: Record<ThemeKey, string[]> = {
    cave: ['corrupted-warden', 'hollow-sentinel', 'mournland-hound'],
    flooded: ['skeleton', 'wraith', 'skeleton', 'grey-wight'],
    rootbarrow: ['wolf', 'mournland-hound', 'skeleton', 'wolf'],
    crypt: ['skeleton', 'skeleton', 'corrupted-warden', 'wraith'],
    vault: ['hollow-sentinel', 'corrupted-warden', 'wraith'],
    tidecave: ['corrupted-warden', 'mournland-hound', 'wraith'],
    mourn: ['skeleton', 'wraith', 'mournland-hound', 'grey-wight', 'corrupted-warden'],
  };
  const pool = spawnPools[theme];
  const levelScale = 0.85 + (ruin.threat - 1) * 0.17;

  for (const r of rooms) {
    if (r.role === 'entrance' || r.role === 'boss' || r.role === 'ante') continue;
    const cx = (r.gx + 0.5) * CELL, cz = (r.gz + 0.5) * CELL;
    const count = r.role === 'treasure' ? 4 : 3;
    for (let k = 0; k < count; k++) {
      const angle = (k / count) * Math.PI * 2 + r.index * 1.1;
      const sx = cx + Math.cos(angle) * 11;
      const sz = cz + Math.sin(angle) * 9;
      if (canStand(sx, sz, 1.5)) {
        const arch = pool[(r.index + k) % pool.length];
        spawns.push({ archetype: arch, x: sx, z: sz, levelScale: levelScale * (r.role === 'treasure' && k === 0 ? 1.35 : 1) });
      }
    }
  }

  root.add(b.build(assets.textures));

  // Fog & lighting tuned for claustrophobic subterranean PS1 mist (Step 4.1)
  const fogHex = isVelmora ? 0x1b2020 : theme === 'flooded' ? 0x142328 : theme === 'cave' ? 0x221a18 : theme === 'vault' ? 0x1c1a28 : 0x17161d;
  const fogFar = isVelmora ? 92 : 64;

  const returnTownHint = ruin.id === 'spire-third-drawer' ? { x: 47, z: 46 } : null;
  void returnTownHint;

  return {
    id: `dungeon:${ruin.id}`,
    kind: 'dungeon',
    name: isVelmora ? 'Velmora & the Mournstone Vault' : ruin.name,
    subtitle: `${ruin.region.toUpperCase()} · THREAT ${ruin.threatLabel}`,
    region: ruin.region,
    root,
    collision,
    interactables,
    npcs: [],
    spawns,
    heightAt,
    canStand: (x, z) => canStand(x, z, 0.9),
    fogHex,
    fogNear: isVelmora ? 26 : 12,
    fogFar,
    ambientColor: isVelmora ? 0x80908c : 0x8890a8,
    ambientIntensity: isCave ? 0.75 : 0.72,
    sunColor: 0x6c7898,
    sunIntensity: 0.18,
    bounds: { minX: CELL * 1.5, maxX: (GW - 1.5) * CELL, minZ: CELL * 1.5, maxZ: (GH - 1.5) * CELL },
    spawnPoint: { x: spawnX, z: spawnZ, facing: 0 },
    fogGatePos,
    bossSpawn,
    bossArenaRadius: 38,
    hasBoss: isVelmora,
    mournstonePos,
    ruin,
    dungeonTheme: theme,
    mapMarkers: [
      { x: entX - 14, z: entZ - 6, label: 'FAR LANTERN', kind: 'lantern' },
      { x: entX, z: entZ - r0.hd * CELL + 3.5, label: 'SURFACE EXIT', kind: 'exit' },
      { x: chestAX, z: chestAZ, label: loot[0].itemId || 'CHEST', kind: 'chest' },
      { x: chestBX, z: chestBZ, label: loot[1].itemId || 'CHEST', kind: 'chest' },
    ],
    extraUpdate: (_dt, time) => {
      if (leverInter && portGroup) {
        const targetY = leverInter.opened ? 11 : 0;
        portGroup.position.y += (targetY - portGroup.position.y) * 0.15;
        leverMesh.rotation.x += ((leverInter.opened ? -0.85 : 0) - leverMesh.rotation.x) * 0.2;
      }
      if (isVelmora) {
        const gem = interactables.find((it) => it.id === 'mournstone_altar')?.mesh;
        if (gem) {
          gem.rotation.y = time * 0.9;
          gem.position.y = 5.6 + Math.sin(time * 2.1) * 0.4;
        }
      }
    },
  };
}


function isBossArenaCell(gx: number, gz: number, rooms: Room[]): boolean {
  const br = rooms[rooms.length - 1];
  if (br.role !== 'boss') return false;
  return Math.abs(gx - br.gx) <= br.hw + 1 && Math.abs(gz - br.gz) <= br.hd + 2;
}

function addChest(
  root: THREE.Group,
  interactables: Interactable[],
  cb: { addCircle(x: number, z: number, r: number): void },
  assets: PS1Assets,
  x: number, z: number,
  itemId?: string, _weaponId?: string, coins?: number, id = 'chest',
) {
  const { group, lid } = createChestMesh(assets);
  group.position.set(x, 0.26, z);
  root.add(group);
  cb.addCircle(x, z, 1.4);
  interactables.push({
    id,
    type: 'chest',
    x, y: 0, z,
    radius: 6.2,
    label: 'OPEN TREASURE CHEST',
    itemId,
    coins,
    mesh: lid,
  });
}
