import * as THREE from 'three';
import { BatchSet, ENV_TILES, VIL_TILES, tile } from './meshBatcher';
import { makeSpriteGeometry, applyFrameUV } from './sprites';
import { PS1Assets } from './ps1Renderer';

export interface PropCallbacks {
  addCircle(x: number, z: number, r: number): void;
  addBox(cx: number, cz: number, hw: number, hd: number): void;
  addFlame(x: number, y: number, z: number, size?: number): void;
}

function rotXZ(cx: number, cz: number, yaw: number, lx: number, lz: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [cx + lx * c + lz * s, cz - lx * s + lz * c];
}

/** Timber-and-stone cottage with pitched gable roof, chimney, door and lit windows. */
export function buildCottage(
  b: BatchSet,
  cb: PropCallbacks,
  cx: number, cz: number, groundY: number,
  w: number, d: number, wallH: number, roofH: number,
  yaw: number, // multiples of PI/2
  opts: { roofTile?: typeof VIL_TILES.slate; plasterTile?: typeof VIL_TILES.plaster; lit?: boolean } = {},
) {
  const roofT = opts.roofTile || VIL_TILES.slate;
  const wallT = opts.plasterTile || VIL_TILES.plaster;

  // Stone foundation courses around base
  b.box('village', cx, groundY, cz, w + 0.5, 1.2, d + 0.5, { side: VIL_TILES.foundation, top: VIL_TILES.foundation, yaw, shade: 0.9, shadeBottom: 0.65 });
  // Main plaster & timber walls above foundation
  b.box('village', cx, groundY + 1.2, cz, w, wallH - 1.2, d, { side: wallT, top: wallT, yaw, shade: 1.05, shadeBottom: 0.8 });
  // Pitched roof
  b.gableRoof('village', cx, groundY + wallH, cz, w, roofH, d, roofT, 'village', wallT, yaw, 1.0);

  // Door on local +Z face, windows on local +-X and front flanks
  const doorOff = rotXZ(cx, cz, yaw, 0, d / 2 + 0.06);
  b.box('village', doorOff[0], groundY + 1.2, doorOff[1], 2.2, 3.2, 0.16, {
    side: VIL_TILES.door, front: VIL_TILES.door, back: VIL_TILES.door, yaw, shade: 1.05, shadeBottom: 1.0,
  });

  const winT = opts.lit !== false ? VIL_TILES.litWindow : VIL_TILES.shutterWin;
  for (const sideSign of [-1, 1]) {
    const wo = rotXZ(cx, cz, yaw, sideSign * (w / 2 + 0.05), 0.5);
    b.box('village', wo[0], groundY + 2.0, wo[1], 0.14, 2.4, 2.4, {
      side: winT, front: winT, back: winT, yaw, shade: 1.15, shadeBottom: 1.05, kind: opts.lit !== false ? 'unlit' : 'lit',
    });
  }

  // Stone chimney rising from roof slope
  const ch = rotXZ(cx, cz, yaw, w * 0.26, -d * 0.22);
  b.box('env', ch[0], groundY + wallH - 0.5, ch[1], 1.5, roofH + 2.6, 1.5, { side: ENV_TILES.mossAshlar, top: ENV_TILES.slab, yaw, shade: 0.85, shadeBottom: 0.7 });

  // Collider covering footprint (approximate with bounding circle & box for unrotated quarters)
  const isRot90 = Math.abs(Math.abs(Math.sin(yaw)) - 1) < 0.01;
  cb.addBox(cx, cz, (isRot90 ? d : w) * 0.5 + 0.2, (isRot90 ? w : d) * 0.5 + 0.2);
}

/** Point light warm window glow not needed per house since lit window tile is unlit (bright). */

export function buildLanternPost(
  b: BatchSet,
  cb: PropCallbacks,
  x: number, groundY: number, z: number,
  height = 5.2,
) {
  b.box('env', x, groundY, z, 0.45, height, 0.45, { side: ENV_TILES.grateA, top: ENV_TILES.woodA, shade: 0.85, shadeBottom: 0.6 });
  b.box('env', x, groundY + height, z, 1.3, 0.3, 1.3, { side: ENV_TILES.woodA, shade: 0.9 });
  b.box('env', x, groundY + height + 2.0, z, 1.4, 0.35, 1.4, { side: ENV_TILES.slab, shade: 1.0 });
  // Lantern glow core (small amber cube unlit)
  b.box('village', x, groundY + height + 0.3, z, 0.9, 1.7, 0.9, { side: VIL_TILES.litWindow, kind: 'unlit', shade: 1.2, shadeBottom: 1.2 });
  cb.addCircle(x, z, 0.55);
  cb.addFlame(x, groundY + height + 0.2, z, 2.6);
}

/** Far Lantern shrine: gothic stone plinth with steps, lantern housing & brazier flame. */
export function buildFarLanternShrine(
  b: BatchSet,
  cb: PropCallbacks,
  x: number, groundY: number, z: number,
) {
  b.box('env', x, groundY, z, 6.4, 0.55, 6.4, { side: ENV_TILES.flagA, top: ENV_TILES.flagB, shade: 0.95, shadeBottom: 0.9 });
  b.box('env', x, groundY + 0.55, z, 4.2, 0.55, 4.2, { side: ENV_TILES.ashlarA, top: ENV_TILES.ashlarB, shade: 1.0, shadeBottom: 0.95 });
  b.box('env', x, groundY + 1.1, z, 2.4, 2.4, 2.4, { side: ENV_TILES.mossAshlar, top: ENV_TILES.slab, shade: 1.05, shadeBottom: 0.85 });
  // Four iron corner posts around lantern cage
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      b.box('env', x + sx * 1.15, groundY + 3.5, z + sz * 1.15, 0.26, 3.4, 0.26, { side: ENV_TILES.grateA, shade: 0.95 });
    }
  }
  // Iron cap roof
  b.cone('env', x, groundY + 6.9, z, 2.1, 0.15, 2.2, 4, ENV_TILES.slab, ENV_TILES.slab, 0.95);
  cb.addCircle(x, z, 2.6);
  cb.addFlame(x, groundY + 3.3, z, 4.6);
}

export function buildMarketStall(
  b: BatchSet,
  cb: PropCallbacks,
  cx: number, groundY: number, cz: number,
  yaw = 0, awningTile = VIL_TILES.awning,
) {
  const p = (lx: number, lz: number) => rotXZ(cx, cz, yaw, lx, lz);
  // Wooden counter
  b.box('village', cx, groundY, cz, 6.4, 2.0, 2.6, { side: VIL_TILES.planks, top: VIL_TILES.planks, yaw, shade: 1.05, shadeBottom: 0.8 });
  // Four posts
  for (const sx of [-3.0, 3.0]) {
    for (const sz of [-1.5, 1.5]) {
      const [px, pz] = p(sx, sz);
      b.box('env', px, groundY, pz, 0.3, 5.2, 0.3, { side: ENV_TILES.woodA, yaw, shade: 0.95 });
    }
  }
  // Slanted striped awning canopy
  const c0 = rotXZ(cx, cz, yaw, -3.8, -2.6);
  const c1 = rotXZ(cx, cz, yaw, 3.8, -2.6);
  const c2 = rotXZ(cx, cz, yaw, 3.8, 2.4);
  const c3 = rotXZ(cx, cz, yaw, -3.8, 2.4);
  b.quad('village',
    [c0[0], groundY + 5.6, c0[1]],
    [c1[0], groundY + 5.6, c1[1]],
    [c2[0], groundY + 4.9, c2[1]],
    [c3[0], groundY + 4.9, c3[1]],
    awningTile, 1.08, 1.05, 'lit');
  // Crates & barrels beside stall
  const [k1x, k1z] = p(-4.6, 0.5);
  b.box('env', k1x, groundY, k1z, 1.6, 1.6, 1.6, { side: ENV_TILES.woodA, yaw: yaw + 0.3, shade: 0.95 });
  const [b1x, b1z] = p(4.4, -0.5);
  b.cone('env', b1x, groundY, b1z, 0.85, 0.75, 2.1, 8, ENV_TILES.woodB, ENV_TILES.woodA, 0.95);

  const is90 = Math.abs(Math.abs(Math.sin(yaw)) - 1) < 0.01;
  cb.addBox(cx, cz, is90 ? 1.8 : 3.4, is90 ? 3.4 : 1.8);
}

export function buildStoneWell(b: BatchSet, cb: PropCallbacks, cx: number, groundY: number, cz: number) {
  b.cone('env', cx, groundY, cz, 2.8, 2.8, 2.2, 10, ENV_TILES.mossAshlar, ENV_TILES.ashlarB, 0.95);
  // Dark water surface inside well
  b.cone('ow', cx, groundY + 1.2, cz, 2.0, 2.0, 0.1, 8, OW_PLAIN.waterShallow, OW_PLAIN.waterDeep, 0.6);
  // Posts & little gable roof
  b.box('env', cx - 2.4, groundY, cz, 0.35, 5.5, 0.35, { side: ENV_TILES.woodA, shade: 0.9 });
  b.box('env', cx + 2.4, groundY, cz, 0.35, 5.5, 0.35, { side: ENV_TILES.woodA, shade: 0.9 });
  b.gableRoof('village', cx, groundY + 5.5, cz, 5.8, 2.4, 3.2, VIL_TILES.slate, 'village', VIL_TILES.planks, Math.PI / 2, 0.95);
  cb.addCircle(cx, cz, 3.0);
}

const OW_PLAIN = {
  waterShallow: tile(1, 1), waterDeep: tile(0, 1),
};

export function buildBannerPole(b: BatchSet, cx: number, groundY: number, cz: number, bannerTile = VIL_TILES.bannerCrown) {
  b.box('env', cx, groundY, cz, 0.3, 10, 0.3, { side: ENV_TILES.grateA, shade: 0.9 });
  b.quad('village',
    [cx - 2, groundY + 9.2, cz + 0.15], [cx + 2, groundY + 9.2, cz + 0.15],
    [cx + 2, groundY + 3.4, cz + 0.15], [cx - 2, groundY + 3.4, cz + 0.15],
    bannerTile, 1.0, 0.85, 'lit');
}

/** Gothic pointed arch gateway built from stone pillars + arch trim blocks. */
export function buildGothicGate(
  b: BatchSet,
  cb: PropCallbacks,
  cx: number, groundY: number, cz: number,
  openingW = 12, height = 15, yaw = 0,
) {
  const sideW = 4.5;
  const pL = rotXZ(cx, cz, yaw, -(openingW / 2 + sideW / 2), 0);
  const pR = rotXZ(cx, cz, yaw, (openingW / 2 + sideW / 2), 0);
  b.box('env', pL[0], groundY, pL[1], sideW, height, 5.5, { side: ENV_TILES.ashlarA, top: ENV_TILES.slab, yaw, shade: 1.0, shadeBottom: 0.7 });
  b.box('env', pR[0], groundY, pR[1], sideW, height, 5.5, { side: ENV_TILES.ashlarA, top: ENV_TILES.slab, yaw, shade: 1.0, shadeBottom: 0.7 });
  // Arch trim overhead (gothic arches texture from env row 1!)
  const archOff = height - 1;
  b.box('env', cx, groundY + archOff, cz, openingW + sideW * 2, 4.5, 5.0, { side: ENV_TILES.archA, front: ENV_TILES.archA, back: ENV_TILES.archB, top: ENV_TILES.slab, yaw, shade: 1.0, shadeBottom: 0.85 });
  // Battlements along top
  b.box('env', cx, groundY + height + 3.5, cz, openingW + sideW * 2 + 1, 2.6, 5.6, { side: ENV_TILES.battlement, top: ENV_TILES.slab, yaw, shade: 1.0 });

  // Colliders for the two towers (approximate axis aligned unless rotated)
  const is90 = Math.abs(Math.abs(Math.sin(yaw)) - 1) < 0.01;
  for (const [px, pz] of [pL, pR]) {
    cb.addBox(px, pz, is90 ? 2.8 : sideW / 2 + 0.2, is90 ? sideW / 2 + 0.2 : 2.8);
  }
  void archOff;
}

/** Opens chest: returns a small Group with hinged lid pivot stored so opening animates. */
export function createChestMesh(assets: PS1Assets): { group: THREE.Group; lid: THREE.Group } {
  const group = new THREE.Group();
  // Use textured quads from env atlas (dark wood & riveted slab bands)
  const tex = assets.textures['env_atlas'];
  const mkMat = () => {
    const m = new THREE.MeshBasicMaterial({ map: tex, vertexColors: true, side: THREE.DoubleSide });
    return m;
  };
  const bodyGeo = new THREE.BoxGeometry(2.2, 1.2, 1.5);
  colorBoxUVs(bodyGeo, 64, 128); // wood door/planks tile (col 1 row 2 -> u=64, y=128)
  const body = new THREE.Mesh(bodyGeo, mkMat());
  body.position.y = 0.6;
  group.add(body);

  const lidPivot = new THREE.Group();
  lidPivot.position.set(0, 1.2, -0.75);
  const lidGeo = new THREE.BoxGeometry(2.3, 0.55, 1.6);
  lidGeo.translate(0, 0.25, 0.75);
  colorBoxUVs(lidGeo, 192, 192); // riveted slab tile (col 3 row 3)
  const lidMesh = new THREE.Mesh(lidGeo, mkMat());
  lidPivot.add(lidMesh);
  group.add(lidPivot);
  return { group, lid: lidPivot };
}

function colorBoxUVs(geo: THREE.BoxGeometry, pxU: number, pxY: number) {
  // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z, each 4 verts (0..23)
  const dims = { w: 256, h: 256 };
  const u0 = (pxU + 1) / dims.w, u1 = (pxU + 62) / dims.w;
  const vT = 1 - (pxY + 1) / dims.h, vB = 1 - (pxY + 62) / dims.h;
  const faceUVs = [u0, vT, u1, vT, u0, vB, u1, vB];
  const uvArr = geo.attributes.uv.array as Float32Array;
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      uvArr[f * 8 + v * 2] = faceUVs[v * 2];
      uvArr[f * 8 + v * 2 + 1] = faceUVs[v * 2 + 1];
    }
  }
  uvArr[0]; // keep non-null
  // Add vertex colors all white (material has vertexColors=true)
  const count = geo.attributes.position.count;
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { cols[i * 3] = 1.05; cols[i * 3 + 1] = 1.0; cols[i * 3 + 2] = 0.95; }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}

export function createFloatingIconBillboard(assets: PS1Assets, iconCol: number, size = 4.5): THREE.Mesh {
  const geo = makeSpriteGeometry(64, 64);
  applyFrameUV(geo, 256, 64, { u: iconCol * 64, y: 0, w: 64, h: 64 }, false);
  const mat = new THREE.MeshBasicMaterial({
    map: assets.textures['icons_atlas'],
    alphaTest: 0.4,
    side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(geo, mat);
  m.scale.set(size / 64, size / 64, 1);
  return m;
}
