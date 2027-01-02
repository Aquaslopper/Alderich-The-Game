import * as THREE from 'three';
import { atlasTextureKey, ATLAS_DIMS, ps1LitMaterial, ps1BasicTexMaterial } from './ps1Renderer';

export interface Tile {
  u: number;
  y: number;
  w: number;
  h: number;
}

export function tile(col: number, row: number): Tile {
  return { u: col * 64, y: row * 64, w: 64, h: 64 };
}

// Named environment tiles (environment_atlas.h defines)
export const ENV_TILES = {
  flagA: tile(0, 0), flagB: tile(1, 0), ashlarA: tile(2, 0), ashlarB: tile(3, 0),
  archA: tile(0, 1), archB: tile(1, 1), grateA: tile(2, 1), grateB: tile(3, 1),
  woodA: tile(0, 2), woodB: tile(1, 2), gargoyle: tile(2, 2), crossRelief: tile(3, 2),
  battlement: tile(0, 3), cobble: tile(1, 3), mossAshlar: tile(2, 3), slab: tile(3, 3),
};

// Overworld terrain atlas tiles (overworld_atlas.h defines)
export const OW_TILES = {
  grassA: tile(0, 0), grassB: tile(1, 0), forestA: tile(2, 0), forestB: tile(3, 0),
  waterDeep: tile(0, 1), waterShallow: tile(1, 1), waterFoam: tile(2, 1), shore: tile(3, 1),
  roadA: tile(0, 2), roadB: tile(1, 2), roadC: tile(2, 2), roadD: tile(3, 2),
  rockA: tile(0, 3), rockB: tile(1, 3), ashA: tile(2, 3), ashB: tile(3, 3),
};

// Village architecture atlas (scripts/build_ps1_assets.py)
export const VIL_TILES = {
  plaster: tile(0, 0), shutterWin: tile(1, 0), litWindow: tile(2, 0), foundation: tile(3, 0),
  slate: tile(0, 1), slateDark: tile(1, 1), thatch: tile(2, 1), stoneRoof: tile(3, 1),
  door: tile(0, 2), planks: tile(1, 2), bannerCrown: tile(2, 2), awning: tile(3, 2),
  bannerWarden: tile(0, 3), coals: tile(1, 3), dirt: tile(2, 3), sign: tile(3, 3),
};

interface BatchData {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
  idx: number[];
  verts: number;
}

export interface BoxOpts {
  side?: Tile;
  top?: Tile;
  front?: Tile;
  back?: Tile;
  left?: Tile;
  right?: Tile;
  shade?: number;
  shadeBottom?: number;
  yaw?: number;
  kind?: 'lit' | 'unlit';
}

type V3 = [number, number, number];

export class BatchSet {
  private batches = new Map<string, BatchData>();

  private getBatch(atlas: string, kind: 'lit' | 'unlit'): BatchData {
    const key = `${atlas}:${kind}`;
    let b = this.batches.get(key);
    if (!b) {
      b = { pos: [], norm: [], uv: [], col: [], idx: [], verts: 0 };
      this.batches.set(key, b);
    }
    return b;
  }

  quad(
    atlas: string,
    p0: V3, p1: V3, p2: V3, p3: V3,
    t: Tile,
    shade = 1,
    shadeBottom?: number,
    kind: 'lit' | 'unlit' = 'lit',
  ) {
    const b = this.getBatch(atlas, kind);
    const dims = ATLAS_DIMS[atlas] || { w: 256, h: 256 };
    // Compute outward normal assuming p0 TL, p1 TR, p2 BR, p3 BL
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    // n = v x u
    let nx = vy * uz - vz * uy;
    let ny = vz * ux - vx * uz;
    let nz = vx * uy - vy * ux;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;

    const sb = shadeBottom !== undefined ? shadeBottom : shade * 0.86;
    const u0 = (t.u + 0.08) / dims.w;
    const u1 = (t.u + t.w - 0.08) / dims.w;
    const vT = 1 - (t.y + 0.08) / dims.h;
    const vB = 1 - (t.y + t.h - 0.08) / dims.h;

    const pts = [p0, p1, p2, p3];
    const us = [u0, u1, u1, u0];
    const vs = [vT, vT, vB, vB];
    const ss = [shade, shade, sb, sb];
    for (let i = 0; i < 4; i++) {
      b.pos.push(pts[i][0], pts[i][1], pts[i][2]);
      b.norm.push(nx, ny, nz);
      b.uv.push(us[i], vs[i]);
      b.col.push(ss[i], ss[i], ss[i]);
    }
    const base = b.verts;
    b.idx.push(base, base + 3, base + 2, base, base + 2, base + 1);
    b.verts += 4;
  }

  tri(atlas: string, a: V3, bpt: V3, c: V3, t: Tile, shade = 1, kind: 'lit' | 'unlit' = 'lit') {
    const b = this.getBatch(atlas, kind);
    const dims = ATLAS_DIMS[atlas] || { w: 256, h: 256 };
    const ux = bpt[0] - a[0], uy = bpt[1] - a[1], uz = bpt[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const pts = [a, bpt, c];
    const uvs = [
      [(t.u + 0.5) / dims.w, 1 - (t.y + 0.5) / dims.h],
      [(t.u + t.w - 0.5) / dims.w, 1 - (t.y + 0.5) / dims.h],
      [(t.u + t.w * 0.5) / dims.w, 1 - (t.y + t.h - 0.5) / dims.h],
    ];
    for (let i = 0; i < 3; i++) {
      b.pos.push(pts[i][0], pts[i][1], pts[i][2]);
      b.norm.push(nx, ny, nz);
      b.uv.push(uvs[i][0], uvs[i][1]);
      b.col.push(shade, shade, shade);
    }
    const base = b.verts;
    b.idx.push(base, base + 1, base + 2);
    b.verts += 3;
  }

  box(atlas: string, cx: number, yB: number, cz: number, w: number, h: number, d: number, opts: BoxOpts = {}) {
    const side = opts.side || tile(2, 0);
    const top = opts.top || side;
    const front = opts.front || side;
    const back = opts.back || side;
    const left = opts.left || side;
    const right = opts.right || side;
    const sh = opts.shade !== undefined ? opts.shade : 1;
    const shb = opts.shadeBottom;
    const kind = opts.kind || 'lit';
    const yaw = opts.yaw || 0;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const hw = w / 2, hd = d / 2;
    const rot = (lx: number, ly: number, lz: number): V3 => [
      cx + lx * cosY + lz * sinY,
      yB + ly,
      cz - lx * sinY + lz * cosY,
    ];

    // Front (+Z local)
    this.quad(atlas, rot(-hw, h, hd), rot(hw, h, hd), rot(hw, 0, hd), rot(-hw, 0, hd), front, sh, shb, kind);
    // Back (-Z local)
    this.quad(atlas, rot(hw, h, -hd), rot(-hw, h, -hd), rot(-hw, 0, -hd), rot(hw, 0, -hd), back, sh * 0.94, shb, kind);
    // Left (-X local)
    this.quad(atlas, rot(-hw, h, -hd), rot(-hw, h, hd), rot(-hw, 0, hd), rot(-hw, 0, -hd), left, sh * 0.88, shb, kind);
    // Right (+X local)
    this.quad(atlas, rot(hw, h, hd), rot(hw, h, -hd), rot(hw, 0, -hd), rot(hw, 0, hd), right, sh * 0.92, shb, kind);
    // Top
    this.quad(atlas, rot(-hw, h, -hd), rot(hw, h, -hd), rot(hw, h, hd), rot(-hw, h, hd), top, sh, sh, kind);
  }

  /** Pitched gable roof: ridge along local Z, overhanging eaves along X. */
  gableRoof(
    atlas: string,
    cx: number, yBase: number, cz: number,
    w: number, h: number, d: number,
    roofTile: Tile, gableAtlas: string, gableTile: Tile,
    yaw = 0, shade = 1,
  ) {
    const oh = 0.5; // overhang in world units
    const hw = w / 2 + oh;
    const hd = d / 2 + oh * 0.7;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const rot = (lx: number, ly: number, lz: number): V3 => [
      cx + lx * cosY + lz * sinY,
      yBase + ly,
      cz - lx * sinY + lz * cosY,
    ];
    // Left slope (from -hw eave up to ridge x=0)
    this.quad(atlas, rot(-hw, 0, -hd), rot(0, h, -hd), rot(0, h, hd), rot(-hw, 0, hd), roofTile, shade * 0.92, shade * 0.92);
    // Right slope
    this.quad(atlas, rot(0, h, -hd), rot(hw, 0, -hd), rot(hw, 0, hd), rot(0, h, hd), roofTile, shade, shade);
    // Gable triangles (front & back)
    this.tri(gableAtlas, rot(-w / 2, 0, d / 2), rot(0, h - oh * 0.6, d / 2), rot(w / 2, 0, d / 2), gableTile, shade * 0.95);
    this.tri(gableAtlas, rot(w / 2, 0, -d / 2), rot(0, h - oh * 0.6, -d / 2), rot(-w / 2, 0, -d / 2), gableTile, shade * 0.9);
  }

  cone(atlas: string, cx: number, yB: number, cz: number, rB: number, rT: number, h: number, segs: number, sideTile: Tile, capTile?: Tile, shade = 1) {
    const b = this.getBatch(atlas, 'lit');
    const dims = ATLAS_DIMS[atlas] || { w: 256, h: 256 };
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const p0: V3 = [cx + Math.cos(a0) * rB, yB, cz + Math.sin(a0) * rB];
      const p1: V3 = [cx + Math.cos(a1) * rB, yB, cz + Math.sin(a1) * rB];
      const p2: V3 = [cx + Math.cos(a1) * rT, yB + h, cz + Math.sin(a1) * rT];
      const p3: V3 = [cx + Math.cos(a0) * rT, yB + h, cz + Math.sin(a0) * rT];
      // Use two tris via quad unless cone tip -> still quad degenerates cleanly? Avoid degenerate: emit 2 tris.
      const nx = Math.cos((a0 + a1) / 2), nz = Math.sin((a0 + a1) / 2);
      const uvU0 = (sideTile.u + ((i % 3) * 0.33 + 0.06) * sideTile.w) / dims.w;
      const uvU1 = (sideTile.u + Math.min(0.94, ((i % 3) * 0.33 + 0.36) * sideTile.w)) / dims.w;
      const vT = 1 - (sideTile.y + 0.1 * sideTile.h) / dims.h;
      const vB = 1 - (sideTile.y + 0.92 * sideTile.h) / dims.h;
      if (rT < 0.05) {
        // Cone tip triangle
        const cidx = b.verts;
        const tip: V3 = [cx, yB + h, cz];
        const arr = [p1, p0, tip];
        const us = [uvU1, uvU0, (uvU0 + uvU1) / 2];
        const vs = [vB, vB, vT];
        for (let k = 0; k < 3; k++) {
          b.pos.push(arr[k][0], arr[k][1], arr[k][2]);
          b.norm.push(nx, 0.3, nz);
          b.uv.push(us[k], vs[k]);
          b.col.push(shade * (k === 2 ? 1.08 : 0.85), shade * (k === 2 ? 1.08 : 0.85), shade * (k === 2 ? 1.08 : 0.85));
        }
        b.idx.push(cidx, cidx + 1, cidx + 2);
        b.verts += 3;
      } else {
        // Quad for side strip
        const s = [shade * 0.85, shade * 0.85, shade * 0.9, shade * 0.9];
        const pts = [p3, p2, p1, p0];
        const us = [uvU0, uvU1, uvU1, uvU0];
        const vs = [vT, vT, vB, vB];
        for (let k = 0; k < 4; k++) {
          b.pos.push(pts[k][0], pts[k][1], pts[k][2]);
          b.norm.push(nx, 0, nz);
          b.uv.push(us[k], vs[k]);
          b.col.push(s[k], s[k], s[k]);
        }
        const base = b.verts;
        b.idx.push(base, base + 3, base + 2, base, base + 2, base + 1);
        b.verts += 4;
      }
    }
    if (capTile && rT >= 0.05) {
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        this.tri(atlas,
          [cx, yB + h, cz],
          [cx + Math.cos(a0) * rT, yB + h, cz + Math.sin(a0) * rT],
          [cx + Math.cos(a1) * rT, yB + h, cz + Math.sin(a1) * rT],
          capTile, shade, 'lit');
      }
    }
  }

  build(textures: Record<string, THREE.Texture>): THREE.Group {
    const group = new THREE.Group();
    this.batches.forEach((b, key) => {
      if (b.verts === 0) return;
      const [atlas, kind] = key.split(':');
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
      geo.setIndex(b.idx);
      geo.computeBoundingSphere();
      const tex = textures[atlasTextureKey(atlas)];
      const mat = kind === 'unlit' ? ps1BasicTexMaterial(tex, true) : ps1LitMaterial(tex, THREE.DoubleSide);
      const mesh = new THREE.Mesh(geo, mat);
      group.add(mesh);
    });
    return group;
  }
}
