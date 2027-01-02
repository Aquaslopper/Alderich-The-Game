import * as THREE from 'three';
import { HERO_FRAMES, ENEMY_FRAMES, BOSS_FRAMES, HERO_TEX_SIZE, ENEMY_TEX_SIZE, BOSS_TEX_SIZE, FrameRect } from './ps1Sprites';
import { PS1Assets } from './ps1Renderer';

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Builds a 4-vertex plane whose bottom sits at y=0, ordered [TL, TR, BL, BR]. */
export function makeSpriteGeometry(w: number, h: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const hw = w / 2;
  geo.setAttribute('position', new THREE.Float32BufferAttribute([
    -hw, h, 0,   // 0 TL
    hw, h, 0,    // 1 TR
    -hw, 0, 0,   // 2 BL
    hw, 0, 0,    // 3 BR
  ], 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  ], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([
    0, 1, 1, 1, 0, 0, 1, 0,
  ], 2));
  geo.setIndex([0, 2, 1, 2, 3, 1]);
  geo.computeBoundingSphere();
  return geo;
}

export function applyFrameUV(geo: THREE.BufferGeometry, imgW: number, imgH: number, r: FrameRect, flipU = false) {
  const u0 = (r.u + 0.06) / imgW;
  const u1 = (r.u + r.w - 0.06) / imgW;
  const vT = 1 - (r.y + 0.06) / imgH;
  const vB = 1 - (r.y + r.h - 0.06) / imgH;
  const ua = flipU ? u1 : u0;
  const ub = flipU ? u0 : u1;
  const arr = geo.attributes.uv.array as Float32Array;
  arr[0] = ua; arr[1] = vT;   // TL
  arr[2] = ub; arr[3] = vT;   // TR
  arr[4] = ua; arr[5] = vB;   // BL
  arr[6] = ub; arr[7] = vB;   // BR
  geo.attributes.uv.needsUpdate = true;
}

let shadowTex: THREE.Texture | null = null;
function getShadowTexture(): THREE.Texture {
  if (shadowTex) return shadowTex;
  const c = document.createElement('canvas');
  c.width = 32; c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 2, 16, 16, 15);
  g.addColorStop(0, 'rgba(0,0,0,0.75)');
  g.addColorStop(0.6, 'rgba(0,0,0,0.38)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  shadowTex = new THREE.CanvasTexture(c);
  shadowTex.magFilter = THREE.NearestFilter;
  shadowTex.minFilter = THREE.NearestFilter;
  return shadowTex;
}

export function makeShadowMesh(size: number): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    map: getShadowTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.8,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.06;
  m.renderOrder = 1;
  return m;
}

export type SpriteSheetFamily = 'hero' | 'enemy' | 'boss';

export interface VisualState {
  state: 'idle' | 'attack' | 'roll' | 'hurt' | 'dead' | 'windup' | 'recover' | 'guard' | 'cast';
  moving?: boolean;
  facing: number;          // world angle in atan2(x,z) convention (dir = (sin, cos))
  walkDist: number;
  attackElapsed: number;   // seconds into current attack
  attackCombo?: number;    // 0,1,2
  rollElapsed: number;     // seconds into roll
  stateElapsed: number;    // seconds in current enemy state
  deadElapsed: number;
  tintFlash?: number;      // 0..1 red hit flash
}

const HERO_WALK_CYCLE = [1, 2, 3, 2];
export const HERO_STRIDE_STEP = 1.18; // Three.js units per pose (mirrors ALD_STRIDE_STEP 40 vs hero 87)

export class Billboarding {
  root = new THREE.Group();
  body = new THREE.Group();
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshBasicMaterial;
  shadow: THREE.Mesh;
  family: SpriteSheetFamily;
  quadW: number;
  quadH: number;
  lastFrame = -1;
  lastFlip = false;
  lastFacing = 0;
  hoverBase = 0;

  constructor(assets: PS1Assets, texKey: string, family: SpriteSheetFamily, quadW: number, quadH: number, ghostly = false) {
    this.family = family;
    this.quadW = quadW;
    this.quadH = quadH;
    this.geo = makeSpriteGeometry(quadW, quadH);
    const tex = assets.textures[texKey];
    this.mat = new THREE.MeshBasicMaterial({
      map: tex,
      alphaTest: ghostly ? 0.02 : 0.5,
      transparent: ghostly,
      opacity: ghostly ? 0.78 : 1,
      depthWrite: !ghostly,
      color: 0xffffff,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    // Bottom of quad at ground when body sits at quadH*0.45
    this.body.position.y = quadH * 0.45;
    this.mesh.position.set(0, -quadH * 0.45, 0);
    this.body.add(this.mesh);
    this.root.add(this.body);
    this.shadow = makeShadowMesh(quadW * 0.85);
    this.root.add(this.shadow);
    if (family === 'hero') this.setFrame(HERO_FRAMES[4], HERO_TEX_SIZE.w, HERO_TEX_SIZE.h, false);
    else if (family === 'enemy') this.setFrame(ENEMY_FRAMES[0], ENEMY_TEX_SIZE.w, ENEMY_TEX_SIZE.h, false);
    else this.setFrame(BOSS_FRAMES[0], BOSS_TEX_SIZE.w, BOSS_TEX_SIZE.h, false);
  }

  private setFrame(r: FrameRect, iw: number, ih: number, flip: boolean) {
    applyFrameUV(this.geo, iw, ih, r, flip);
  }

  private baseDirections(camPos: THREE.Vector3, facing: number): { dirType: 'back' | 'front' | 'side'; flip: boolean } {
    const fx = Math.sin(facing), fz = Math.cos(facing);
    // Camera horizontal forward (towards look target) and right
    const cx = this.root.position.x - camPos.x;
    const cz = this.root.position.z - camPos.z;
    const cl = Math.hypot(cx, cz) || 1;
    const cfX = cx / cl, cfZ = cz / cl; // from camera toward sprite
    // Screen-right when looking along (cfX, 0, cfZ) with up (0,1,0): right = forward x up?
    // Verified: forward (0,0,1) -> right = (-1,0,0). So right = ( -cfZ, 0, cfX )? Check:
    // (-cfZ, 0, cfX) for cf=(0,1) gives (-1, 0) which matches (-1,0,0). Verify rotation: cf rotated by -90deg around Y: (x,z)->(-z, x). Yes.
    const rX = -cfZ, rZ = cfX;
    const dotFwd = fx * cfX + fz * cfZ;     // >0 moving away from camera
    const dotRight = fx * rX + fz * rZ;     // >0 moving screen-right
    if (Math.abs(dotFwd) >= Math.abs(dotRight)) {
      return dotFwd > 0 ? { dirType: 'back', flip: false } : { dirType: 'front', flip: false };
    }
    return { dirType: 'side', flip: dotRight < 0 };
  }

  update(s: VisualState, camPos: THREE.Vector3, camYaw: number) {
    const d = this.baseDirections(camPos, s.facing);
    this.body.rotation.z = 0;
    this.body.rotation.x = 0;
    this.mesh.position.x = 0;

    if (this.family === 'hero') {
      const stride = Math.floor(s.walkDist / HERO_STRIDE_STEP) & 3;
      const wcol = HERO_WALK_CYCLE[stride];
      const moving = s.moving !== undefined ? s.moving : s.walkDist > 0;
      let idx = d.dirType === 'back' ? 0 : d.dirType === 'front' ? 4 : 8;
      let flip = d.dirType === 'side' ? d.flip : false;
      let bobPitch = 0;

      if (s.state === 'roll') {
        idx = 15; // ROW_COMBAT COL_ROLL_HURT
        flip = false;
        const t = Math.min(1, s.rollElapsed / (24 / 60));
        // Somersault in facing direction across screen
        const fx = Math.sin(s.facing), fz = Math.cos(s.facing);
        const screenDx = fx * -Math.cos(camYaw) + fz * Math.sin(camYaw);
        const sign = screenDx >= 0 ? -1 : 1;
        this.body.rotation.z = sign * t * Math.PI * 2 * 1.03;
        this.body.position.y = this.quadH * 0.48;
      } else {
        this.body.position.y = this.quadH * 0.45 + (this.hoverBase || 0);
      }

      if (s.state === 'dead') {
        idx = 15;
        this.body.rotation.z = Math.min(1.3, s.deadElapsed * 2.5);
        this.body.position.y = this.quadH * 0.28;
      } else if (s.state === 'hurt') {
        idx = 15;
      } else if (s.state === 'attack') {
        const e = s.attackElapsed;
        const wind = s.attackCombo === 2 ? 0.2 : 0.14;
        if (e < wind) idx = 12; // WINDUP
        else if (e < wind + 0.12) {
          idx = 13; // SLASH
          this.mesh.position.x = (d.dirType === 'side' && d.flip ? -1 : 1) * 0.15;
        } else {
          idx = d.dirType === 'back' ? 0 : d.dirType === 'front' ? 4 : 8;
        }
      } else if (s.state === 'cast') {
        idx = 12;
      } else if (s.state === 'guard') {
        idx = 14; // GUARD shield pose
      } else if (moving) {
        idx = (d.dirType === 'back' ? 0 : d.dirType === 'front' ? 4 : 8) + wcol;
      }

      if (idx !== this.lastFrame || flip !== this.lastFlip || s.state === 'roll') {
        this.setFrame(HERO_FRAMES[idx], HERO_TEX_SIZE.w, HERO_TEX_SIZE.h, flip);
        this.lastFrame = idx;
        this.lastFlip = flip;
      }
      void bobPitch;
    } else if (this.family === 'enemy') {
      // Port of draw_enemy from render.c: base col from direction, overridden by state.
      let col = d.dirType === 'back' ? 1 : d.dirType === 'front' ? 0 : 2;
      let row = 0;
      let flip = d.dirType === 'side' ? d.flip : false;
      this.body.position.y = this.quadH * 0.45 + (this.hoverBase || 0);

      if (s.state === 'dead') {
        row = 2;
        if (s.deadElapsed < 0.2) col = 1;       // crumble_a (frame 9)
        else if (s.deadElapsed < 0.4) col = 2;   // crumble_b (frame 10)
        else col = 3;                           // collapse (frame 11)
      } else if (s.state === 'hurt') {
        row = 2; col = 0;                       // hurt (frame 8)
      } else if (s.state === 'windup') {
        row = 1;
        col = s.stateElapsed < s.windupDuration - 0.2 ? 0 : 1; // windup_a -> windup_b
        // Overhead glow tint pulsing on blade
      } else if (s.state === 'recover' || s.state === 'attack') {
        row = 1;
        col = s.stateElapsed < 0.14 ? 2 : 3;    // slam (6) -> recover (7)
      } else if ((s.moving !== undefined ? s.moving : s.walkDist > 0) && col === 2) {
        col = (Math.floor(s.walkDist / 1.35) & 1) ? 3 : 2; // march_right alternates with idle_right
      }

      const frame = row * 4 + col;
      if (frame !== this.lastFrame || flip !== this.lastFlip) {
        this.setFrame(ENEMY_FRAMES[frame], ENEMY_TEX_SIZE.w, ENEMY_TEX_SIZE.h, flip);
        this.lastFrame = frame;
        this.lastFlip = flip;
      }
    } else {
      // Boss frames: 0 idle, 1 walk, 2 windup, 3 slash, 4 cast, 5 collapse
      let frame = (s.moving !== undefined ? s.moving : s.walkDist > 0) ? 1 : 0;
      this.body.position.y = this.quadH * 0.45;
      this.body.rotation.z = 0;
      if (s.state === 'dead') {
        frame = 5;
        this.body.position.y = this.quadH * 0.3 - Math.min(0.5, s.deadElapsed * 0.3);
      } else if (s.state === 'hurt') {
        frame = 0;
        this.body.rotation.z = 0.12;
      } else if (s.state === 'windup') {
        frame = 2;
      } else if (s.state === 'attack' || s.state === 'recover') {
        frame = s.stateElapsed < 0.18 ? 3 : 0;
      } else if (s.state === 'cast') {
        frame = 4;
      } else if (s.moving !== undefined ? s.moving : s.walkDist > 0) {
        frame = Math.floor(s.walkDist * 1.1) % 2 === 0 ? 1 : 0;
      }
      if (frame !== this.lastFrame) {
        this.setFrame(BOSS_FRAMES[frame], BOSS_TEX_SIZE.w, BOSS_TEX_SIZE.h, false);
        this.lastFrame = frame;
      }
    }

    // Facing angle on screen: root turns so quad normal faces camera horizontally
    const yawToCam = Math.atan2(camPos.x - this.root.position.x, camPos.z - this.root.position.z);
    this.root.rotation.y = yawToCam + (this.family === 'boss' ? wrapAngle(0) : 0);

    // Colour modulation (PS1 POLY_FT4 tint style)
    if (s.tintFlash && s.tintFlash > 0) {
      this.mat.color.setRGB(1 + s.tintFlash * 1.6, 1 - s.tintFlash * 0.4, 1 - s.tintFlash * 0.4);
    } else if (s.state === 'windup') {
      const p = (Math.sin(s.stateElapsed * 28) + 1) * 0.5;
      this.mat.color.setRGB(1.15 + p * 0.4, 0.85 - p * 0.2, 0.7);
    } else if (s.state === 'dead' && this.family === 'enemy' && s.deadElapsed > 0.5) {
      const fade = Math.max(0, 1 - (s.deadElapsed - 0.5) / 1.0);
      this.mat.color.setRGB(fade, fade, fade);
    } else {
      this.mat.color.setRGB(1, 1, 1);
    }
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}

// Helper type augmentation: s.windupDuration is read optionally; attach via interface extension
declare module './sprites' {
  interface VisualState {
    windupDuration: number;
  }
}

// Default windupDuration so callers can omit it via makeVisual helper
export function makeVisual(partial: Partial<VisualState> & Pick<VisualState, 'state' | 'facing'>): VisualState {
  return {
    walkDist: 0, attackElapsed: 0, attackCombo: 0, rollElapsed: 0, stateElapsed: 0, deadElapsed: 0,
    windupDuration: 0.6, ...partial,
  };
}

// ---------------------------------------------------------------------------
// Low-poly 3D wolves (Mournland Hound & Wolf) -- King's Field style PS1 beast
// ---------------------------------------------------------------------------
export interface HoundRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  legs: THREE.Group[];
  head: THREE.Group;
  mats: THREE.MeshLambertMaterial[];
}

export function createWolfModel(dark = false): HoundRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const furCol = dark ? 0x2d2b31 : 0x524438;
  const darkCol = dark ? 0x1c1b20 : 0x3a2f26;
  const mats: THREE.MeshLambertMaterial[] = [];
  const mkMat = (hex: number) => {
    const m = new THREE.MeshLambertMaterial({ color: hex, flatShading: true });
    mats.push(m);
    return m;
  };
  const fur = mkMat(furCol);
  const darkFur = mkMat(darkCol);
  const eyeMat = new THREE.MeshBasicMaterial({ color: dark ? 0xc8f0c0 : 0xe8d890 });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.78, 1.85), fur);
  torso.position.set(0, 1.05, 0);
  bodyGroup.add(torso);

  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.9, 0.8), fur);
  chest.position.set(0, 1.15, 0.55);
  bodyGroup.add(chest);

  const head = new THREE.Group();
  head.position.set(0, 1.5, 1.1);
  bodyGroup.add(head);
  const skull = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.58, 0.65), fur);
  head.add(skull);
  const snout = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.32, 0.55), darkFur);
  snout.position.set(0, -0.08, 0.5);
  head.add(snout);
  const earGeo = new THREE.ConeGeometry(0.16, 0.42, 4);
  const earL = new THREE.Mesh(earGeo, darkFur);
  earL.position.set(-0.2, 0.42, -0.05);
  const earR = earL.clone();
  earR.position.x = 0.2;
  head.add(earL, earR);
  const eyeGeo = new THREE.BoxGeometry(0.1, 0.09, 0.06);
  const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
  eyeL.position.set(-0.18, 0.08, 0.33);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.18;
  head.add(eyeL, eyeR);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.85), darkFur);
  tail.position.set(0, 1.18, -1.2);
  tail.rotation.x = -0.45;
  bodyGroup.add(tail);

  const legs: THREE.Group[] = [];
  const legPos: Array<[number, number]> = [
    [-0.32, 0.65], [0.32, 0.65], [-0.32, -0.65], [0.32, -0.65],
  ];
  const legGeo = new THREE.BoxGeometry(0.22, 0.85, 0.26);
  legGeo.translate(0, -0.425, 0);
  for (const [lx, lz] of legPos) {
    const g = new THREE.Group();
    g.position.set(lx, 0.9, lz);
    const mesh = new THREE.Mesh(legGeo, darkFur);
    g.add(mesh);
    root.add(g);
    legs.push(g);
  }

  const shadow = makeShadowMesh(2.2);
  root.add(shadow);

  return { root, bodyGroup, legs, head, mats };
}

// ---------------------------------------------------------------------------
// FX manager: flames, slashes, sparks, mist, projectiles & pixel particles
// ---------------------------------------------------------------------------
interface TimedFx {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  kind: 'flame' | 'slash' | 'spark' | 'mist' | 'glow';
  baseSize: number;
  vx: number; vy: number; vz: number;
  followY?: boolean;
}

interface FlameSource {
  x: number; y: number; z: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  geo: THREE.BufferGeometry;
  size: number;
  phase: number;
}

interface Particle {
  active: boolean;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  r: number; g: number; b: number;
  life: number; maxLife: number;
  grav: number;
}

function makeCenteredGeo(w: number, h: number): THREE.BufferGeometry {
  const g = makeSpriteGeometry(w, h);
  g.translate(0, -h / 2, 0);
  return g;
}

export class FxManager {
  group = new THREE.Group();
  private timed: TimedFx[] = [];
  private flames: FlameSource[] = [];
  private particles: Particle[] = [];
  private pGeo: THREE.BufferGeometry;
  private pPos: Float32Array;
  private pCol: Float32Array;
  private pPoints: THREE.Points;
  private clock = 0;
  lightPool: THREE.PointLight[] = [];

  constructor(private assets: PS1Assets, scene: THREE.Scene) {
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xffa040, 0, 22, 1.6);
      scene.add(l);
      this.lightPool.push(l);
    }
    this.pPos = new Float32Array(500 * 3);
    this.pCol = new Float32Array(500 * 3);
    for (let i = 0; i < 500; i++) {
      this.particles.push({ active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, r: 1, g: 1, b: 1, life: 0, maxLife: 1, grav: 12 });
      this.pPos[i * 3 + 1] = -999;
    }
    this.pGeo = new THREE.BufferGeometry();
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    this.pGeo.setAttribute('color', new THREE.BufferAttribute(this.pCol, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.22,
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.pPoints = new THREE.Points(this.pGeo, mat);
    this.pPoints.frustumCulled = false;
    this.group.add(this.pPoints);
  }

  makeFlame(x: number, y: number, z: number, size = 1.6, tintHex?: number): THREE.Mesh {
    const geo = makeSpriteGeometry(64, 64);
    applyFrameUV(geo, 256, 128, { u: 0, y: 0, w: 64, h: 64 }, false);
    const mat = new THREE.MeshBasicMaterial({
      map: this.assets.textures['fx_atlas'],
      color: tintHex !== undefined ? new THREE.Color(tintHex) : undefined,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y - size * 0.32, z);
    mesh.scale.setScalar(size / 64);
    // Scale geometry via mesh scale in world units: simpler to keep quad 64x64 scaled:
    this.group.add(mesh);
    this.flames.push({ x, y, z, mesh, mat, geo, size: size / 64 * 64, phase: Math.random() * 10 });
    return mesh;
  }

  removeAllFlames() {
    for (const f of this.flames) {
      this.group.remove(f.mesh);
      f.geo.dispose();
      f.mat.dispose();
    }
    this.flames = [];
  }

  spawnBurst(x: number, y: number, z: number, count: number, hex: number, speed = 6, grav = 14) {
    const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    let spawned = 0;
    for (const p of this.particles) {
      if (p.active) continue;
      p.active = true;
      p.x = x + (Math.random() - 0.5) * 0.5;
      p.y = y + Math.random() * 0.6;
      p.z = z + (Math.random() - 0.5) * 0.5;
      const a = Math.random() * Math.PI * 2;
      const sp = speed * (0.4 + Math.random() * 0.8);
      p.vx = Math.cos(a) * sp;
      p.vz = Math.sin(a) * sp;
      p.vy = Math.random() * speed * 0.9 + 1.5;
      p.r = r; p.g = g; p.b = b;
      p.maxLife = p.life = 0.4 + Math.random() * 0.45;
      p.grav = grav;
      spawned++;
      if (spawned >= count) break;
    }
  }

  spawnSlash(x: number, y: number, z: number, facing: number, variant = 0, sunblade = false) {
    const geo = makeCenteredGeo(64, 64);
    applyFrameUV(geo, 256, 128, { u: variant === 2 ? 64 : 0, y: 64, w: 64, h: 64 }, variant === 1);
    const mat = new THREE.MeshBasicMaterial({
      map: this.assets.textures['fx_atlas'],
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      color: sunblade ? new THREE.Color(1.4, 1.2, 0.6) : new THREE.Color(1, 1, 1),
    });
    const mesh = new THREE.Mesh(geo, mat);
    const fwdX = Math.sin(facing), fwdZ = Math.cos(facing);
    mesh.position.set(x + fwdX * 1.7, y - 0.4, z + fwdZ * 1.7);
    mesh.scale.setScalar(2.6 / 64);
    this.group.add(mesh);
    this.timed.push({ mesh, mat, life: 0.2, maxLife: 0.2, kind: 'slash', baseSize: variant === 2 ? 4.6 : 3.4, vx: fwdX * 3, vy: 0, vz: fwdZ * 3 });
  }

  spawnHitSpark(x: number, y: number, z: number, hexColor = 0xffd070) {
    const geo = makeCenteredGeo(64, 64);
    applyFrameUV(geo, 256, 128, { u: 128, y: 64, w: 64, h: 64 }, false);
    const mat = new THREE.MeshBasicMaterial({
      map: this.assets.textures['fx_atlas'],
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      color: hexColor,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(2.5 / 64);
    this.group.add(mesh);
    this.timed.push({ mesh, mat, life: 0.24, maxLife: 0.24, kind: 'spark', baseSize: 3.6, vx: 0, vy: 0.6, vz: 0 });
    this.spawnBurst(x, y, z, 14, hexColor, 7, 16);
  }

  spawnMistPuff(x: number, y: number, z: number, scale = 0.08) {
    const geo = makeCenteredGeo(64, 64);
    applyFrameUV(geo, 256, 128, { u: 192, y: 64, w: 64, h: 64 }, false);
    const mat = new THREE.MeshBasicMaterial({
      map: this.assets.textures['fx_atlas'],
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(scale * 2 / 64);
    this.group.add(mesh);
    this.timed.push({ mesh, mat, life: 1.8, maxLife: 1.8, kind: 'mist', baseSize: scale * 2.2, vx: (Math.random() - 0.5) * 1.5, vy: 0.5, vz: (Math.random() - 0.5) * 1.5 });
  }

  spawnGlow(x: number, y: number, z: number, colorHex: number, size = 2.5, life = 0.4) {
    const geo = makeCenteredGeo(64, 64);
    applyFrameUV(geo, 256, 128, { u: 128, y: 64, w: 64, h: 64 }, false);
    const mat = new THREE.MeshBasicMaterial({
      map: this.assets.textures['fx_atlas'],
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      color: colorHex,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(size / 64);
    this.group.add(mesh);
    this.timed.push({ mesh, mat, life, maxLife: life, kind: 'glow', baseSize: size, vx: 0, vy: 0, vz: 0 });
  }

  update(dt: number, camPos: THREE.Vector3, nearestLightCenter?: { x: number; y: number; z: number }) {
    this.clock += dt;
    const camYaw = Math.atan2(camPos.x - 0, camPos.z); // unused direct

    // Animate persistent flames (4-frame fx_atlas flame cycle)
    for (const f of this.flames) {
      const frame = Math.floor((this.clock + f.phase) * 11) % 4;
      applyFrameUV(f.geo, 256, 128, { u: frame * 64, y: 0, w: 64, h: 64 }, false);
      // Mesh geometry is 64x64 so scale to desired world size
      const sc = (f.size / 64) * (0.92 + 0.14 * Math.sin(this.clock * 19 + f.phase));
      f.mesh.scale.set(sc, sc, 1);
      f.mesh.rotation.y = Math.atan2(camPos.x - f.mesh.position.x, camPos.z - f.mesh.position.z);
    }

    // Pooled flicker lights assigned to flames nearest the player/camera
    const center = nearestLightCenter || { x: camPos.x, y: camPos.y, z: camPos.z };
    const sorted = this.flames
      .map((f) => ({ f, d: (f.x - center.x) ** 2 + (f.z - center.z) ** 2 }))
      .sort((a, b) => a.d - b.d);
    for (let i = 0; i < this.lightPool.length; i++) {
      const l = this.lightPool[i];
      if (i < sorted.length && sorted[i].d < 5200) {
        const f = sorted[i].f;
        l.position.set(f.x, f.y + 0.6, f.z);
        l.intensity = 18 + 6 * Math.sin(this.clock * 23 + f.phase) + 4 * Math.sin(this.clock * 41 + f.phase * 2);
        l.distance = 20 + f.size * 2;
      } else {
        l.intensity = 0;
      }
    }

    // Timed billboards
    for (let i = this.timed.length - 1; i >= 0; i--) {
      const t = this.timed[i];
      t.life -= dt;
      t.mesh.position.x += t.vx * dt;
      t.mesh.position.y += t.vy * dt;
      t.mesh.position.z += t.vz * dt;
      const prog = 1 - Math.max(0, t.life) / t.maxLife;
      if (t.life <= 0) {
        this.group.remove(t.mesh);
        t.mesh.geometry.dispose();
        t.mat.dispose();
        this.timed.splice(i, 1);
        continue;
      }
      // Face camera horizontally
      t.mesh.rotation.set(0, Math.atan2(camPos.x - t.mesh.position.x, camPos.z - t.mesh.position.z), 0);
      if (t.kind === 'slash') {
        t.mesh.scale.setScalar((t.baseSize * (0.85 + prog * 0.65)) / 64);
        t.mat.opacity = 1 - prog * prog;
        t.mesh.rotation.z = -0.6 + prog * 1.5;
      } else if (t.kind === 'spark') {
        t.mesh.scale.setScalar((t.baseSize * (0.7 + prog * 1.1)) / 64);
        t.mat.opacity = 1 - prog;
      } else if (t.kind === 'mist') {
        t.mesh.scale.setScalar((t.baseSize * (0.5 + prog)) / 64);
        t.mat.opacity = 0.42 * (1 - prog);
      } else if (t.kind === 'glow') {
        t.mesh.scale.setScalar((t.baseSize * (1 + prog * 0.8)) / 64);
        t.mat.opacity = 1 - prog;
      }
    }

    // Particles
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.pPos[i * 3 + 1] = -999;
        this.pCol[i * 3] = 0; this.pCol[i * 3 + 1] = 0; this.pCol[i * 3 + 2] = 0;
        continue;
      }
      p.vy -= p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const fade = p.life / p.maxLife;
      this.pPos[i * 3] = p.x; this.pPos[i * 3 + 1] = p.y; this.pPos[i * 3 + 2] = p.z;
      this.pCol[i * 3] = p.r * fade * 1.4;
      this.pCol[i * 3 + 1] = p.g * fade * 1.4;
      this.pCol[i * 3 + 2] = p.b * fade * 1.4;
    }
    this.pGeo.attributes.position.needsUpdate = true;
    this.pGeo.attributes.color.needsUpdate = true;
    void camYaw;
  }

  clearZoneEffects() {
    this.removeAllFlames();
    for (const t of this.timed) {
      this.group.remove(t.mesh);
      t.mesh.geometry.dispose();
      t.mat.dispose();
    }
    this.timed = [];
    for (const p of this.particles) p.active = false;
    for (let i = 0; i < 500; i++) {
      this.pPos[i * 3 + 1] = -999;
      this.pCol[i * 3] = 0; this.pCol[i * 3 + 1] = 0; this.pCol[i * 3 + 2] = 0;
    }
    for (const l of this.lightPool) l.intensity = 0;
  }

  dispose() {
    this.removeAllFlames();
    for (const t of this.timed) {
      t.mesh.geometry.dispose();
      t.mat.dispose();
    }
    this.timed = [];
    this.pGeo.dispose();
    (this.pPoints.material as THREE.Material).dispose();
  }
}
