// Static collision world with spatial hashing (mirrors game.c's push_out idea).
// Supports circles and axis-aligned boxes; actors slide along surfaces smoothly.

export type Collider =
  | { type: 'circle'; x: number; z: number; r: number; id?: number }
  | { type: 'box'; x: number; z: number; hw: number; hd: number; id?: number };

const CELL_SIZE = 24;

export class CollisionWorld {
  private cells = new Map<string, Collider[]>();
  all: Collider[] = [];

  private key(ix: number, iz: number): string {
    return ix + ',' + iz;
  }

  private insert(c: Collider, minX: number, minZ: number, maxX: number, maxZ: number) {
    this.all.push(c);
    const ix0 = Math.floor(minX / CELL_SIZE);
    const ix1 = Math.floor(maxX / CELL_SIZE);
    const iz0 = Math.floor(minZ / CELL_SIZE);
    const iz1 = Math.floor(maxZ / CELL_SIZE);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = this.key(ix, iz);
        let list = this.cells.get(k);
        if (!list) {
          list = [];
          this.cells.set(k, list);
        }
        list.push(c);
      }
    }
  }

  addCircle(x: number, z: number, r: number) {
    const c: Collider = { type: 'circle', x, z, r };
    this.insert(c, x - r, z - r, x + r, z + r);
  }

  addBox(cx: number, cz: number, hw: number, hd: number) {
    const c: Collider = { type: 'box', x: cx, z: cz, hw, hd };
    this.insert(c, cx - hw, cz - hd, cx + hw, cz + hd);
  }

  clear() {
    this.cells.clear();
    this.all.length = 0;
  }

  /** Pushes position (in/out {x,z}) out of static geometry by `radius`. */
  resolve(pos: { x: number; z: number }, radius: number, iterations = 3) {
    for (let it = 0; it < iterations; it++) {
      const ix = Math.floor(pos.x / CELL_SIZE);
      const iz = Math.floor(pos.z / CELL_SIZE);
      let moved = false;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = this.cells.get(this.key(ix + dx, iz + dz));
          if (!list) continue;
          for (const c of list) {
            if (c.type === 'circle') {
              const ddx = pos.x - c.x;
              const ddz = pos.z - c.z;
              const minD = radius + c.r;
              const d2 = ddx * ddx + ddz * ddz;
              if (d2 < minD * minD) {
                const d = Math.sqrt(d2) || 0.001;
                const push = minD - d;
                pos.x += (ddx / d) * push;
                pos.z += (ddz / d) * push;
                moved = true;
              }
            } else {
              const lx = pos.x - c.x;
              const lz = pos.z - c.z;
              const px = c.hw + radius - Math.abs(lx);
              const pz = c.hd + radius - Math.abs(lz);
              if (px > 0 && pz > 0) {
                if (px < pz) pos.x += (lx >= 0 ? 1 : -1) * px;
                else pos.z += (lz >= 0 ? 1 : -1) * pz;
                moved = true;
              }
            }
          }
        }
      }
      if (!moved) break;
    }
  }
}
