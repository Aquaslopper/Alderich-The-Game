import * as THREE from 'three';
import { PS1Assets, PS1Renderer, loadPS1Assets } from './ps1Renderer';
import { InputManager } from './input';
import { BuiltZone, Interactable, NpcInstance, EnemySpawnDef, disposeGroup } from './zones';
import { buildOverworld, overworldRegionAt, OW_REGION_FOG } from './buildOverworld';
import { buildSettlement, townArrivalOnOverworld } from './buildSettlement';
import { buildDungeon } from './buildDungeon';
import { Billboarding, FxManager, createWolfModel, HoundRig, makeVisual } from './sprites';
import {
  ENEMY_ARCHETYPES, EnemyArchetype, WEAPONS, WARD_EFFECTS, SPELL_DEFS, CLASS_OPTIONS,
  PLAYER_MAX_STAMINA, ATTACK_COST, ROLL_COST, GUARD_COST, GUARD_DAMAGE_PERCENT,
  F_SEC, ALD_ROLL_IFRAME_FIRST, ALD_ROLL_IFRAME_LAST, ALD_ROLL_DURATION, ALD_HITSTOP_FRAMES,
  HERO_HEIGHT_UNITS,
} from './constants';
import {
  TOWNS, TOWN_BY_ID, RUINS, RUIN_BY_ID, ALL_MARKERS, MARKER_BY_ZONE,
  ARTIFACT_BY_ID, worldToAtlas,
} from '../data/lore';
import { DialogueGraph, DialogueNode, NpcDialogueContext } from './uiTypes';
import { buildNpcDialogue, makeLoreGraph } from './dialogue';
import { wrapText } from './pixelFont';
import { Mode, MenuRow, HudMenuState, HudModel, HudOverlayItem, ItemPopup } from './gameState';
import { renderHud } from './hud';
import { audio } from './audio';

const SAVE_KEY = 'alderich-psx-memory-card-v1';
let fallbackSaveMemory: string | null = null;

interface SpawnRecord {
  def: EnemySpawnDef;
  state: 'dormant' | 'active' | 'dead';
  enemy?: EnemyRt;
}

interface EnemyRt {
  uid: number;
  arche: EnemyArchetype;
  rec?: SpawnRecord;
  x: number; y: number; z: number;
  facing: number;
  hp: number; maxHp: number;
  state: 'idle' | 'chase' | 'windup' | 'attack' | 'recover' | 'hurt' | 'dead';
  stateTime: number;
  stateDur: number;
  cooldown: number;
  walkDist: number;
  moving: boolean;
  knockX: number; knockZ: number;
  homeX: number; homeZ: number;
  aggro: boolean;
  bound: number;
  tintFlash: number;
  isBoss?: boolean;
  summonedMinions?: boolean;
  ringCooldown?: number;
  attackDidHit?: boolean;
  sprite?: Billboarding;
  hound?: HoundRig;
  scaleMul: number;
  levelScale: number;
}

interface ProjectileRt {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number;
  dmg: number;
  color: number;
  friendly: boolean;
  kind: 'sunlance' | 'fireball' | 'soul' | 'windwave';
  aoe: number;
  mesh: THREE.Mesh;
  trailTimer: number;
}

interface RingRt {
  x: number; y: number; z: number;
  r: number;
  maxR: number;
  life: number;
  maxLife: number;
  dmg: number;
  hitPlayer: boolean;
  mesh: THREE.Mesh;
}

interface SavePayload {
  version: number;
  classId: string;
  crowns: number;
  weaponId: string;
  weaponLevel: number;
  ownedWeapons: string[];
  ownedArtifacts: string[];
  equippedWards: string[];
  spellId: string;
  flags: Record<string, boolean>;
  flagNumbers: Record<string, number>;
  visitedTowns: string[];
  visitedZones: string[];
  openedChests: string[];
  bossSlain: boolean;
  zoneId: string;
  x: number;
  z: number;
  facing: number;
}

interface DialogueRt {
  graph: DialogueGraph;
  nodeId: string;
  pageIndex: number;
  charsShown: number;
  showChoices: boolean;
  selectedChoice: number;
  npc?: NpcInstance;
}

interface MenuRt {
  page: string;
  index: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function turnToward(cur: number, target: number, maxStep: number): number {
  const d = angleDiff(target, cur);
  if (Math.abs(d) <= maxStep) return target;
  return cur + Math.sign(d) * maxStep;
}

function disposeActorVisuals(e: EnemyRt) {
  if (e.sprite) {
    e.sprite.root.removeFromParent();
    e.sprite.dispose();
    e.sprite.shadow.geometry.dispose();
    (e.sprite.shadow.material as THREE.Material).dispose();
  }
  if (e.hound) {
    e.hound.root.removeFromParent();
    const seenG = new Set<THREE.BufferGeometry>();
    e.hound.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !seenG.has(m.geometry)) {
        seenG.add(m.geometry);
        m.geometry.dispose();
      }
    });
    e.hound.mats.forEach((m) => m.dispose());
  }
}

export class GameEngine {
  assets!: PS1Assets;
  ps1!: PS1Renderer;
  fx!: FxManager;
  input: InputManager;
  scene!: THREE.Scene;
  camera!: THREE.PerspectiveCamera;

  hudCtx: CanvasRenderingContext2D;
  private rafId = 0;
  private disposed = false;
  private lastNow = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private fps = 60;
  private cpuMs = 5;
  private clockTime = 0;

  // Modes & UI state
  mode: Mode = 'boot';
  bootTime = 0;
  titleIndex = 0;
  classIndex = 0;
  hasSave = false;
  controlsReturn: Mode = 'title';

  // Player state
  heroSprite!: Billboarding;
  private playerLantern!: THREE.PointLight;
  px = 0; py = 0; pz = 0;
  facing = Math.PI;
  hp = 100; maxHp = 100;
  mp = 60; maxMp = 60;
  st = 100; maxSt = 100;
  flasks = 3; maxFlasks = 3;
  crowns = 45;
  weaponId = 'iron-sword';
  weaponLevel = 0;
  ownedWeapons: string[] = ['iron-sword'];
  ownedArtifacts: string[] = [];
  equippedWards: string[] = [];
  spellId = 'sunlance';
  classId = 'knight';

  pState: 'idle' | 'attack' | 'roll' | 'hurt' | 'dead' | 'guard' | 'cast' = 'idle';
  pTime = 0;
  pDur = 0.4;
  walkDist = 0;
  moving = false;
  comboIndex = 0;
  comboQueued = false;
  attackDidHit = false;
  rollDirX = 0; rollDirZ = 0;
  stamDelay = 0;
  mpRegenAcc = 0;
  rollBuffTimer = 0;
  hurtHp: number | undefined = undefined;
  hurtTrailTimer = 0;
  hurtFlash = 0;
  healFlash = 0;
  footstepsDist = 0;

  // Camera
  camYaw = 0; // angle of camera look dir (sin(camYaw), cos(camYaw)); 0 = +Z
  camDist = 11.5;
  camShake = 0;
  hitstop = 0;
  private camPosCur = new THREE.Vector3(0, 8, -12);

  // Zones & actors
  zone!: BuiltZone;
  private zoneCache = new Map<string, BuiltZone>();
  private enemyGroup = new THREE.Group();
  private projGroup = new THREE.Group();
  private spawnRecords: SpawnRecord[] = [];
  private enemies: EnemyRt[] = [];
  private uidCounter = 1;
  private spawnTickTimer = 0;

  boss?: EnemyRt;
  bossActive = false;
  bossSlain = false;
  vanquishedTimer = 0;

  // Projectiles & rings
  private projectiles: ProjectileRt[] = [];
  private rings: RingRt[] = [];

  // Persistent progression & memory card
  flags: Record<string, boolean> = {};
  flagNumbers: Record<string, number> = {};
  visitedTowns: string[] = [];
  visitedZones: string[] = [];
  openedChests: string[] = [];
  private checkpoint = { zoneId: 'town:alderhelm', x: 0, z: 0, facing: Math.PI };

  // Transitions & banners
  fadeAlpha = 0;
  private pendingZoneSwitch: null | (() => void) = null;
  private fadeMode: 'none' | 'out' | 'in' = 'none';
  bannerTimer = 0;
  bannerMax = 3.2;
  bannerTitle = '';
  bannerSub = '';
  toastText = '';
  toastTimer = 0;
  itemPopup?: ItemPopup;

  // Lock-on & interact prompt
  private lockTarget?: EnemyRt;
  private currentPrompt?: Interactable;

  // Overlays & menus/dialogues
  private hudOverlays: HudOverlayItem[] = [];
  private floaters: Array<{ x: number; y: number; z: number; vy: number; text: string; color: string; life: number }> = [];
  private dlg?: DialogueRt;
  private menu?: MenuRt;
  private mapIndex = 0;
  private endingTitle = '';
  private endingLines: string[] = [];
  private endingIndex = 0;
  private controlsScroll = 0;
  onOpenSource?: () => void;
  onExitToTitle?: () => void;

  // Profiler flag (SELECT / P)
  profilerVisible = true;

  constructor(private glCanvas: HTMLCanvasElement, private hudCanvas: HTMLCanvasElement, input: InputManager) {
    this.input = input;
    const ctx = hudCanvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.hudCtx = ctx;
    this.hudCanvas.width = 320;
    this.hudCanvas.height = 240;
  }

  async init() {
    this.assets = await loadPS1Assets();
    if (this.disposed) return;
    this.ps1 = new PS1Renderer(this.glCanvas);
    this.scene = this.ps1.scene;
    this.camera = this.ps1.camera;
    this.fx = new FxManager(this.assets, this.scene);
    this.scene.add(this.fx.group, this.enemyGroup, this.projGroup);

    const hw = HERO_HEIGHT_UNITS * (92 / 87);
    this.heroSprite = new Billboarding(this.assets, 'hero_atlas', 'hero', hw, HERO_HEIGHT_UNITS);
    this.scene.add(this.heroSprite.root);

    this.playerLantern = new THREE.PointLight(0xffc070, 0, 22, 1.4);
    this.scene.add(this.playerLantern);

    // Title vista diorama in Alderhelm
    this.loadZoneImmediate('town:alderhelm', { x: -4, z: 34, facing: Math.PI });
    this.pState = 'idle';
    this.hasSave = this.hasSavedData();
    this.input.attach();
    this.mode = 'boot';
    this.bootTime = 0;
    this.lastNow = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  // -------------------------------------------------------------------------
  // Session & Save Management
  // -------------------------------------------------------------------------
  hasSavedData(): boolean {
    try {
      return !!localStorage.getItem(SAVE_KEY);
    } catch {
      return !!fallbackSaveMemory;
    }
  }

  private readSave(): SavePayload | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY) || fallbackSaveMemory;
      return raw ? (JSON.parse(raw) as SavePayload) : null;
    } catch {
      return null;
    }
  }

  saveGame() {
    const payload: SavePayload = {
      version: 1,
      classId: this.classId,
      crowns: this.crowns,
      weaponId: this.weaponId,
      weaponLevel: this.weaponLevel,
      ownedWeapons: [...this.ownedWeapons],
      ownedArtifacts: [...this.ownedArtifacts],
      equippedWards: [...this.equippedWards],
      spellId: this.spellId,
      flags: { ...this.flags },
      flagNumbers: { ...this.flagNumbers },
      visitedTowns: [...this.visitedTowns],
      visitedZones: [...this.visitedZones],
      openedChests: [...this.openedChests],
      bossSlain: this.bossSlain,
      zoneId: this.zone.id,
      x: this.px,
      z: this.pz,
      facing: this.facing,
    };
    const str = JSON.stringify(payload);
    try {
      localStorage.setItem(SAVE_KEY, str);
    } catch {
      fallbackSaveMemory = str;
    }
    fallbackSaveMemory = str;
    this.hasSave = true;
  }

  private applySave(s: SavePayload) {
    this.classId = s.classId || 'knight';
    this.crowns = s.crowns;
    this.weaponId = s.weaponId || 'iron-sword';
    this.weaponLevel = s.weaponLevel || 0;
    this.ownedWeapons = s.ownedWeapons?.length ? s.ownedWeapons : ['iron-sword'];
    this.ownedArtifacts = s.ownedArtifacts || [];
    this.equippedWards = s.equippedWards || [];
    this.spellId = s.spellId || 'sunlance';
    this.flags = s.flags || {};
    this.flagNumbers = s.flagNumbers || {};
    this.visitedTowns = s.visitedTowns || [];
    this.visitedZones = s.visitedZones || [];
    this.openedChests = s.openedChests || [];
    this.bossSlain = !!s.bossSlain;
    this.recalcStats(true);
    this.hp = this.maxHp; this.mp = this.maxMp; this.st = this.maxSt;
    this.flasks = this.maxFlasks;
    this.loadZoneImmediate(s.zoneId || 'town:alderhelm', { x: s.x, z: s.z, facing: s.facing });
    this.checkpoint = { zoneId: this.zone.id, x: this.px, z: this.pz, facing: this.facing };
    this.pState = 'idle';
    this.mode = 'playing';
    this.fadeAlpha = 0;
    this.fadeMode = 'none';
    this.showBanner(this.zone.name.toUpperCase(), this.zone.subtitle, 3);
  }

  loadSavedGame(): boolean {
    const s = this.readSave();
    if (!s) return false;
    this.applySave(s);
    audio.init();
    audio.play('lantern');
    return true;
  }

  private initDefaultSession(classIdx = 0) {
    const cls = CLASS_OPTIONS[classIdx] || CLASS_OPTIONS[0];
    this.classId = cls.id;
    this.crowns = 40;
    this.weaponId = 'iron-sword';
    this.weaponLevel = 0;
    this.ownedWeapons = ['iron-sword'];
    this.ownedArtifacts = [];
    this.equippedWards = [];
    this.spellId = 'sunlance';
    this.flags = {};
    this.flagNumbers = {};
    this.visitedTowns = ['alderhelm'];
    this.visitedZones = ['town:alderhelm'];
    this.openedChests = [];
    this.bossSlain = false;
    this.bossActive = false;
    this.vanquishedTimer = 0;
    this.recalcStats(true);
    this.hp = this.maxHp; this.mp = this.maxMp; this.st = this.maxSt;
    this.flasks = this.maxFlasks;
    this.checkpoint = { zoneId: 'town:alderhelm', x: 0, z: 60, facing: Math.PI };
  }

  startNewGame(classIdx = 0) {
    audio.init();
    this.initDefaultSession(classIdx);
    this.pState = 'idle';
    this.loadZoneImmediate('town:alderhelm');
    this.checkpoint = { zoneId: this.zone.id, x: this.px, z: this.pz, facing: this.facing };
    this.mode = 'playing';
    this.fadeAlpha = 1;
    this.fadeMode = 'in';
    this.showBanner('ALDERHELM', 'WHITE-STONE CAPITAL · FROSTMOON, YEAR 413', 4);
    this.toast('Speak with E (Cross). South Gate leads to the King\'s Road.', 5.5);
    this.saveGame();
    audio.setAmbientMode('town');
    audio.play('lantern');
  }

  // External warp (Debug bar, Codex, Milestone demo cards)
  warpToZone(zoneId: string) {
    audio.init();
    if (this.mode === 'boot' || this.mode === 'title' || this.mode === 'class_select' || this.ownedWeapons.length === 0) {
      this.initDefaultSession(0);
      this.mode = 'playing';
    }
    this.mode = 'playing';
    this.bossActive = false;
    this.loadZoneImmediate(zoneId);
    if (zoneId.startsWith('town:')) {
      const tid = zoneId.slice(5);
      if (!this.visitedTowns.includes(tid)) this.visitedTowns.push(tid);
    }
    this.fadeAlpha = 0.9;
    this.fadeMode = 'in';
    this.mode = 'playing';
    audio.init();
    audio.setAmbientMode(this.zone.kind === 'dungeon' ? 'dungeon' : this.zone.kind === 'town' ? 'town' : 'overworld');
  }

  runMilestoneDemo(step: string) {
    audio.init();
    this.initDefaultSession(0);
    this.mode = 'playing';
    this.bossSlain = false;
    this.bossActive = false;

    if (step === '2.3') {
      // Standing on King's Road directly in front of Hearthcross portal prompt
      const m = ALL_MARKERS.find((mk) => mk.id === 'hearthcross')!;
      this.loadZoneImmediate('overworld', { x: m.worldX, z: m.worldZ + 27, facing: Math.PI });
      this.showBanner('KING\'S ROAD', 'STEP 2.3 · SEAMLESS ZONE ENTRY', 3.5);
      this.toast('Press E (Cross) to enter Hearthcross — or walk closer!', 7);
    } else if (step === '3.1') {
      this.loadZoneImmediate('town:alderhelm', { x: -3, z: 16, facing: Math.PI });
      this.visitedTowns.push('alderhelm');
      this.showBanner('ALDERHELM', 'STEP 3.1 · PARAMETRIC SETTLEMENT BUILDER', 4);
      this.toast('Hall of the Sun, cottages, market stalls, well & lantern posts generated.', 7);
    } else if (step === '3.2') {
      this.loadZoneImmediate('town:alderhelm');
      const keeper = this.zone.npcs.find((n) => n.role === 'lampkeeper') || this.zone.npcs[0];
      if (keeper) {
        this.px = keeper.x + 2.8;
        this.pz = keeper.z + 2.2;
        this.facing = Math.atan2(keeper.x - this.px, keeper.z - this.pz);
        this.startDialogueForNpc(keeper);
      }
      this.showBanner('FAR LANTERN', 'STEP 3.2 · DIALOGUE, REST & LORE', 3);
    } else if (step === '4.1') {
      this.loadZoneImmediate('dungeon:embervein-deep-seal', { x: 13 * 6, z: 18 * 6, facing: 0 });
      // Position inside first hall entrance so cavern walls, stalagmites & torches frame the shot
      const r1X = (32 + 0.5) * 6;
      this.px = (13 + 0.5) * 6;
      this.pz = 17 * 6;
      this.loadZoneImmediate('dungeon:embervein-deep-seal', { x: this.px, z: this.pz, facing: 0 });
      void r1X;
      this.showBanner('EMBERVEIN DEEP SEAL', 'STEP 4.1 · CAVES & DUNGEONS', 4);
      this.toast('Subterranean builder: cavern stone, portcullis lever, rune altars & Grey Wind fog.', 8);
    } else if (step === '4.2') {
      this.loadZoneImmediate('dungeon:barrowgate-last-gate');
      const chestB = this.zone.interactables.find((it) => it.id.startsWith('chestB_'));
      if (chestB) {
        this.px = chestB.x;
        this.pz = chestB.z + 3.4;
        this.facing = Math.PI; // face north toward chest
      }
      // Give modest crowns & place near crypt enemies
      this.crowns = 85;
      this.showBanner('BARROW ROAD BARROWS', 'STEP 4.2 · ENEMIES, LOOT & EQUIPMENT', 4);
      this.toast('Open the chest with E (Cross) — ESC opens the Equipment & Relic menu.', 9);
    } else if (step === '4.3') {
      this.weaponId = 'sunblade';
      this.ownedWeapons.push('sunblade');
      this.ownedArtifacts.push('sunblade');
      this.hp = this.maxHp = 130;
      this.flasks = this.maxFlasks = 4;
      this.loadZoneImmediate('dungeon:velmora-mournstone-vault');
      if (this.boss && this.zone.fogGatePos) {
        this.px = this.boss.x;
        this.pz = this.boss.z + 28;
        this.facing = Math.PI;
        this.startBossFight();
      }
      this.showBanner('THE CROWNED LICH', 'STEP 4.3 · BOSS OF VELMORA', 3.5);
      this.toast('Sunblade equipped for this showcase! Roll with Space, strike with J, cast with F.', 9);
    }
    this.mode = 'playing';
    this.fadeAlpha = 0;
    this.fadeMode = 'none';
    audio.setAmbientMode(this.zone.kind === 'dungeon' ? (this.bossActive ? 'boss' : 'dungeon') : 'town');
  }

  // -------------------------------------------------------------------------
  // Derived stats & passives
  // -------------------------------------------------------------------------
  private hasWard(id: string) {
    return this.equippedWards.includes(id);
  }

  private recalcStats(fillAll = false) {
    const cls = CLASS_OPTIONS.find((c) => c.id === this.classId) || CLASS_OPTIONS[0];
    const oldHpRatio = this.hp / Math.max(1, this.maxHp);
    const oldMpRatio = this.mp / Math.max(1, this.maxMp);
    const bless = (this.flagNumbers.blessCount || 0) * 15;

    let hp = (cls.id === 'knight' ? 120 : cls.id === 'paladin' ? 110 : 105) + bless;
    let mp = cls.id === 'knight' ? 50 : cls.id === 'paladin' ? 70 : 65;
    let st = PLAYER_MAX_STAMINA + (cls.id === 'knight' ? 10 : cls.id === 'witch-hunter' ? 5 : 0);

    if (this.hasWard('tome-first-circle')) mp += 20;
    if (this.hasWard('rune-of-aldur')) st += 30;
    if (this.hasWard('grey-lamp')) mp += 20;
    if (this.hasWard('iron-crown')) { hp += 40; st += 30; }
    if (this.hasWard('mournstone')) { mp += 60; hp -= 20; }

    this.maxHp = hp; this.maxMp = mp; this.maxSt = st;
    this.maxFlasks = 4;
    if (fillAll) {
      this.hp = this.maxHp; this.mp = this.maxMp; this.st = this.maxSt;
      this.flasks = this.maxFlasks;
    } else {
      this.hp = clamp(Math.round(oldHpRatio * this.maxHp), 1, this.maxHp);
      this.mp = clamp(Math.round(oldMpRatio * this.maxMp), 0, this.maxMp);
      this.st = Math.min(this.st, this.maxSt);
    }
  }

  private weaponDamageBase(): number {
    return WEAPONS[this.weaponId]?.damage ?? 18;
  }

  // -------------------------------------------------------------------------
  // Zone management
  // -------------------------------------------------------------------------
  private getBuiltZone(zoneId: string): BuiltZone {
    const cached = this.zoneCache.get(zoneId);
    if (cached) {
      // Refresh LRU order
      this.zoneCache.delete(zoneId);
      this.zoneCache.set(zoneId, cached);
      return cached;
    }
    let built: BuiltZone;
    if (zoneId === 'overworld') {
      built = buildOverworld(this.assets, this.fx);
    } else if (zoneId.startsWith('town:')) {
      const town = TOWN_BY_ID[zoneId.slice(5)] || TOWNS[0];
      built = buildSettlement(town, this.assets, this.fx);
    } else if (zoneId.startsWith('dungeon:')) {
      const ruin = RUIN_BY_ID[zoneId.slice('dungeon:'.length)] || RUINS[0];
      built = buildDungeon(ruin, this.assets, this.fx);
    } else {
      built = buildOverworld(this.assets, this.fx);
    }
    this.zoneCache.set(zoneId, built);
    while (this.zoneCache.size > 8) {
      const firstKey = this.zoneCache.keys().next().value as string | undefined;
      if (!firstKey || (this.zone && this.zone.id === firstKey)) break;
      const evict = this.zoneCache.get(firstKey)!;
      this.zoneCache.delete(firstKey);
      evict.root.removeFromParent();
      disposeGroup(evict.root);
    }
    return built;
  }

  private clearEnemies() {
    for (const e of this.enemies) disposeActorVisuals(e);
    this.enemies = [];
    this.boss = undefined;
  }

  private clearProjectilesAndRings() {
    for (const p of this.projectiles) {
      this.projGroup.remove(p.mesh);
      p.mesh.geometry.dispose();
      (p.mesh.material as THREE.Material).dispose();
    }
    this.projectiles = [];
    for (const r of this.rings) {
      this.projGroup.remove(r.mesh);
      r.mesh.geometry.dispose();
      (r.mesh.material as THREE.Material).dispose();
    }
    this.rings = [];
  }

  private loadZoneImmediate(zoneId: string, posOverride?: { x: number; z: number; facing?: number }) {
    if (this.zone) this.zone.root.removeFromParent();
    this.clearEnemies();
    this.clearProjectilesAndRings();
    this.fx.clearZoneEffects();
    this.lockTarget = undefined;

    this.bossActive = false;
    this.zone = this.getBuiltZone(zoneId);
    this.scene.add(this.zone.root);

    // Sync persistent opened chests on this zone
    for (const it of this.zone.interactables) {
      if (it.type === 'chest' && this.openedChests.includes(it.id)) {
        it.opened = true;
        if (it.mesh) it.mesh.rotation.x = -1.7;
      }
    }

    // Spawn Far Lantern & torch flames from plan
    for (const f of this.zone.flameSpots || []) {
      this.fx.makeFlame(f.x, f.y, f.z, f.size, f.tintHex);
    }

    // Player placement
    const sp = posOverride || this.zone.spawnPoint;
    let sx = sp.x, sz = sp.z;
    if (this.zone.canStand && !this.zone.canStand(sx, sz)) {
      sx = this.zone.spawnPoint.x; sz = this.zone.spawnPoint.z;
    }
    this.px = sx;
    this.pz = sz;
    this.py = this.zone.heightAt(sx, sz);
    this.facing = posOverride?.facing !== undefined ? posOverride.facing : this.zone.spawnPoint.facing;
    this.pState = 'idle';
    this.pTime = 0;
    this.walkDist = 0;
    this.moving = false;
    this.heroSprite.root.visible = true;
    this.heroSprite.root.position.set(this.px, this.py, this.pz);

    // Spawn record pool for zone enemies (non-boss)
    this.spawnRecords = this.zone.spawns.map((def) => ({ def, state: 'dormant' as const }));
    this.spawnNearbyEnemies(true);

    // Boss dormant setup on Velmora if not yet slain
    if (this.zone.hasBoss && !this.bossSlain && this.zone.bossSpawn) {
      this.boss = this.createEnemyFromArche('boss', this.zone.bossSpawn.x, this.zone.bossSpawn.z, 1);
      this.boss.maxHp = 950;
      this.boss.hp = 950;
      this.boss.homeX = this.zone.bossSpawn.x;
      this.boss.homeZ = this.zone.bossSpawn.z;
      this.boss.facing = 0; // face north toward fog gate
    }

    this.camYaw = this.facing;
    this.updateCamera(1);

    // Banners & visited tracking
    if (zoneId !== 'town:alderhelm' || this.mode === 'playing') {
      if (zoneId !== 'overworld') {
        this.showBanner(this.zone.name.toUpperCase(), this.zone.subtitle, 3.2);
      }
    }
    if (!this.visitedZones.includes(zoneId)) this.visitedZones.push(zoneId);
    if (this.zone.kind === 'town' && this.zone.town) {
      if (!this.visitedTowns.includes(this.zone.town.id)) this.visitedTowns.push(this.zone.town.id);
    }
  }

  private travelTo(zoneId: string, pos?: { x: number; z: number; facing?: number }) {
    if (this.fadeMode !== 'none') return;
    this.pendingZoneSwitch = () => {
      this.loadZoneImmediate(zoneId, pos);
      audio.setAmbientMode(this.zone.kind === 'dungeon' ? 'dungeon' : this.zone.kind === 'town' ? 'town' : 'overworld');
      this.mode = 'playing';
    };
    this.fadeMode = 'out';
    audio.play('gate');
  }

  private interactWithTarget() {
    const it = this.currentPrompt;
    if (!it) return;
    audio.init();

    if (it.type === 'enter' || it.type === 'exit') {
      const target = it.targetZone;
      if (!target) return;
      this.pendingZoneSwitch = null;
      let arrival: { x: number; z: number; facing?: number } | undefined;
      if (target === 'overworld') {
        if (this.zone.kind === 'town' && this.zone.town) {
          arrival = townArrivalOnOverworld(this.zone.town.id);
        } else if (this.zone.kind === 'dungeon' && this.zone.ruin) {
          const rid = this.zone.ruin.id;
          arrival = (() => {
            const m = MARKER_BY_ZONE[`dungeon:${rid}`];
            if (m) return { x: m.worldX, z: m.worldZ + 38, facing: 0 };
            
            return undefined;
          })();
        }
      }
      // Quest progression hint
      this.travelTo(target, arrival);
    } else if (it.type === 'lantern') {
      this.openLanternDialogue(it.loreTitle || 'Far Lantern');
    } else if (it.type === 'npc') {
      const npc = this.zone.npcs[it.npcIndex ?? -1];
      if (npc) this.startDialogueForNpc(npc);
    } else if (it.type === 'chest') {
      this.openChest(it);
    } else if (it.type === 'lore') {
      audio.play('confirm');
      this.startDialogue(makeLoreGraph(it.loreTitle || this.zone.name, 'Inscription', it.loreLines || [this.zone.name]));
    } else if (it.type === 'fog_gate') {
      if (!this.bossActive && this.boss && !this.bossSlain) {
        it.opened = true;
        if (it.mesh) it.mesh.visible = false;
        // Place player just inside arena facing boss
        this.px = it.x;
        this.pz = it.z + 22;
        this.facing = Math.atan2(this.boss.x - this.px, this.boss.z - this.pz);
        this.camYaw = this.facing;
        this.startBossFight();
      }
    } else if (it.type === 'lever') {
      it.opened = !it.opened;
      audio.play('gate');
      this.toast(it.opened ? 'Portcullis raised — something glints in the side vault!' : 'Iron portcullis sealed.', 4);
      this.camShake = 0.25;
    } else if (it.type === 'mournstone') {
      if (this.bossSlain) this.openCrownChoice();
      else this.toast('The Mournstone drinks the air. Its keeper still lives.', 3.5);
    }
  }

  private openChest(it: Interactable) {
    if (it.opened) {
      this.toast('The chest is empty.', 2.2);
      return;
    }
    it.opened = true;
    if (!this.openedChests.includes(it.id)) this.openedChests.push(it.id);
    audio.play('chest');
    this.fx.spawnBurst(it.x, it.y + 1.5, it.z, 24, 0xffd570, 5, 10);
    if (it.itemId) {
      this.grantArtifact(it.itemId);
    } else {
      const c = it.coins || 50;
      this.crowns += c;
      audio.play('coins');
      this.itemPopup = {
        name: `${c} Royal Crowns`,
        tier: 'TREASURE',
        type: 'Currency',
        power: 'Minted in Alderhelm and spent on tempering, flasks and blessings.',
        timer: 5.5,
      };
      this.toast(`Found ${c} crowns!`, 4);
    }
  }

  private grantArtifact(id: string) {
    const art = ARTIFACT_BY_ID[id];
    const isNew = !this.ownedArtifacts.includes(id);
    if (isNew) this.ownedArtifacts.push(id);

    if (WEAPONS[id]) {
      if (!this.ownedWeapons.includes(id)) this.ownedWeapons.push(id);
      this.weaponId = id; // auto-equip powerful weapon finds so player feels it immediately
      this.toast(`Equipped ${WEAPONS[id].name}!`, 4.5);
    } else {
      // Auto-equip into ward slot if space or if nothing equipped
      if (!this.equippedWards.includes(id) && this.equippedWards.length < 2) {
        this.equippedWards.push(id);
        this.recalcStats(false);
      }
    }
    this.recalcStats(false);
    audio.play('item');
    this.itemPopup = {
      name: art?.name || id,
      tier: art?.tier || 'Relic',
      type: art?.type || 'relic',
      power: art?.power || '',
      curse: art?.curse || null,
      timer: 7.5,
    };
    this.saveGame();
  }

  private openLanternDialogue(name: string) {
    audio.play('lantern');
    const g: DialogueGraph = {
      start: 'l',
      nodes: {
        l: {
          id: 'l', speaker: 'Far Lantern', title: name, texKey: 'npc_lampkeeper',
          pages: ['Its oil is long spent, yet its flame does not waver. Rest here and the Grey Wind draws back.'],
          choices: [
            { label: 'Rest by the flame (Heal, Flasks, Save & Respawn foes)', action: 'rest_lantern' },
            { label: 'Leave the lantern.', action: 'close' },
          ],
        },
      },
    };
    this.startDialogue(g);
  }

  private doRest(kind: 'lantern' | 'inn') {
    this.hp = this.maxHp;
    this.mp = this.maxMp;
    this.st = this.maxSt;
    this.flasks = this.maxFlasks;
    this.hurtHp = undefined;
    this.healFlash = 1;
    audio.play('lantern');
    audio.setAmbientMode(this.zone.kind === 'town' ? 'town' : 'dungeon');

    if (this.hasWard('roll-of-nine-hearths')) this.rollBuffTimer = 180;

    // Respawn regular foes (not boss once slain)
    this.clearNonBossEnemies();
    for (const r of this.spawnRecords) r.state = 'dormant';
    this.spawnNearbyEnemies(true);

    this.checkpoint = { zoneId: this.zone.id, x: this.px, z: this.pz, facing: this.facing };
    this.saveGame();
    this.closeDialogue();
    this.mode = 'playing';
    this.fadeAlpha = 0.75;
    this.fadeMode = 'in';
    this.showBanner(kind === 'lantern' ? 'THE FAR LANTERN BURNS' : 'RESTED BENEATH A ROOF', kind === 'lantern' ? 'HP, MP, STAMINA & FLASKS RESTORED · CHRONICLE SAVED' : 'RESTORED & SAVED TO MEMORY CARD', 3);
    this.toast('Chronicle saved to Memory Card.', 4);
  }

  private clearNonBossEnemies() {
    for (const e of [...this.enemies]) {
      if (!e.isBoss) disposeActorVisuals(e);
    }
    this.enemies = this.enemies.filter((e) => e.isBoss);
    for (const r of this.spawnRecords) {
      r.enemy = undefined;
      if (r.state !== 'dead') r.state = 'dormant';
    }
  }

  private startBossFight() {
    if (!this.boss || this.bossSlain) return;
    this.bossActive = true;
    this.boss.hp = this.boss.maxHp;
    this.boss.state = 'windup';
    this.boss.stateTime = 0;
    this.boss.stateDur = 1.1;
    this.boss.aggro = true;
    audio.play('bossSting');
    audio.setAmbientMode('boss');
    this.camShake = 0.7;
    this.showBanner('THE CROWNED LICH', 'LORD OF VELMORA · BEARER OF THE GREY CROWN', 4);
  }

  private openCrownChoice() {
    const g: DialogueGraph = {
      start: 'c',
      nodes: {
        c: {
          id: 'c', speaker: 'The Mournstone Vault', title: 'Year 413 · The Choice', texKey: 'hero_atlas',
          pages: [
            'The Crowned Lich crumbles to ash. Beside his throne rests The Iron Crown of Alderich — forged for the Unifier and lost since the Lich Wars.',
            'Below it hums the grey gem: the Mournstone. Its legend is carved in every ruin\'s warning: Do not touch the Mournstone.',
          ],
          choices: [
            { label: 'Take the Iron Crown & seal the vault', action: 'ending_crown' },
            { label: 'Touch the Mournstone', action: 'ending_stone' },
            { label: 'Step back and decide later.', action: 'close' },
          ],
        },
      },
    };
    this.startDialogue(g);
  }

  private showEnding(kind: 'crown' | 'stone') {
    this.closeDialogue();
    if (kind === 'crown') {
      this.grantArtifact('iron-crown');
      this.flags.endingCrown = true;
      this.endingTitle = 'THE IRON CROWN';
      this.endingLines = [
        'You lift the Iron Crown from the ash and leave the Mournstone buried beneath its vault.',
        'When spring comes to the Free Houses in Year 413, lamps across Alderich burn warm — and the chronicle remembers your name.',
      ];
    } else {
      this.grantArtifact('mournstone');
      this.flags.endingStone = true;
      this.endingTitle = 'UNRESOLVED';
      this.endingLines = [
        'You touch the Mournstone. Its cold spreads down your arm, and the land outside Velmora blights in a league-wide ring of grey.',
        'Whether it carries a soul, or something wearing a name, remains Unresolved.',
      ];
    }
    this.endingIndex = 0;
    this.itemPopup = undefined;
    this.mode = 'ending';
    audio.play('vanquished');
    this.saveGame();
  }

  // -------------------------------------------------------------------------
  // Dialogue & Menus
  // -------------------------------------------------------------------------
  private makeNpcCtx(): NpcDialogueContext {
    return {
      crowns: this.crowns,
      flasks: this.flasks,
      maxFlasks: this.maxFlasks,
      weaponLevel: this.weaponLevel,
      ownedArtifacts: [...this.ownedArtifacts],
      ownedWeapons: [...this.ownedWeapons],
      flags: { ...this.flags },
      flagNumbers: { ...this.flagNumbers },
      bossSlain: this.bossSlain,
    };
  }

  private startDialogueForNpc(npc: NpcInstance) {
    // Turn NPC gently toward player
    npc.facing = Math.atan2(this.px - npc.x, this.pz - npc.z);
    const graph = buildNpcDialogue(npc, this.makeNpcCtx());
    this.startDialogue(graph, npc);
    audio.setAmbientMode(this.zone.kind === 'town' ? 'town' : 'dungeon');
  }

  private startDialogue(graph: DialogueGraph, npc?: NpcInstance) {
    this.pState = 'idle';
    this.moving = false;
    this.dlg = {
      graph,
      nodeId: graph.start,
      pageIndex: 0,
      charsShown: 0,
      showChoices: false,
      selectedChoice: 0,
      npc,
    };
    const n = this.dlg.graph.nodes[this.dlg.nodeId];
    this.dlg.showChoices = n.pages.length === 0 && !!n.choices && n.choices.length > 0;
    this.mode = 'dialogue';
    audio.play('confirm');
    if (n.onEnter) this.runDialogueAction(n.onEnter);
  }

  private closeDialogue() {
    this.dlg = undefined;
    if (this.mode === 'dialogue') this.mode = 'playing';
  }

  private goDialogueNode(id: string) {
    if (!this.dlg) return;
    const n = this.dlg.graph.nodes[id];
    if (!n) { this.closeDialogue(); return; }
    this.dlg.nodeId = id;
    this.dlg.pageIndex = 0;
    this.dlg.charsShown = 0;
    this.dlg.showChoices = n.pages.length === 0 && !!n.choices && n.choices.length > 0;
    this.dlg.selectedChoice = 0;
    if (n.onEnter) this.runDialogueAction(n.onEnter);
  }

  private runDialogueAction(action: string): 'close' | 'stay' | 'refresh' {
    const d = this.dlg;
    switch (action) {
      case 'close':
        return 'close';
      case 'rest_lantern':
        this.doRest('lantern');
        return 'close';
      case 'rest_inn':
        this.doRest('inn');
        return 'close';
      case 'pray_heal':
        this.hp = this.maxHp; this.mp = this.maxMp;
        this.healFlash = 1;
        audio.play('heal');
        this.toast('Solvar grants rest: HP & MP restored.', 3.5);
        return 'close';
      case 'pray_mana':
        this.mp = this.maxMp;
        this.healFlash = 1;
        audio.play('magic');
        this.toast('Your vessel of the spheres refills.', 3);
        return 'close';
      case 'pray_bless': {
        if (this.crowns < 45) { this.toast('You need 45 crowns.', 3); return 'stay'; }
        if ((this.flagNumbers.blessCount || 0) >= 4) return 'stay';
        this.crowns -= 45;
        this.flagNumbers.blessCount = (this.flagNumbers.blessCount || 0) + 1;
        this.recalcStats(true);
        this.healFlash = 1;
        audio.play('item');
        this.toast('+15 Max HP · Solvar\'s Blessing!', 4);
        return 'close';
      }
      case 'warden_train':
        if (!this.flags.wardenTrained) {
          this.flags.wardenTrained = true;
          audio.play('item');
          this.toast('Warden Footwork learned: rolls cost less stamina.', 4);
        }
        return 'stay';
      case 'maren_give_lamp':
        this.flags.marenLampDone = true;
        this.grantArtifact('grey-lamp');
        return 'stay';
      case 'buy_flask': {
        if (this.flasks >= this.maxFlasks) { this.toast(`Flasks already full (${this.maxFlasks}).`, 3); return 'stay'; }
        if (this.crowns < 20) { this.toast('Not enough crowns (20 needed).', 3); return 'stay'; }
        this.crowns -= 20;
        this.flasks++;
        audio.play('coins');
        void d;
        return 'refresh';
      }
      case 'buy_blade': {
        if (this.ownedWeapons.includes('anvil-blade')) return 'stay';
        if (this.crowns < 90) { this.toast('The falchion costs 90 crowns.', 3); return 'stay'; }
        this.crowns -= 90;
        this.ownedWeapons.push('anvil-blade');
        this.weaponId = 'anvil-blade';
        audio.play('item');
        this.toast('Bought & equipped Deep Anvil Falchion!', 4);
        return 'refresh';
      }
      case 'buy_mp': {
        if (this.crowns < 18) { this.toast('Tincture costs 18 crowns.', 3); return 'stay'; }
        this.crowns -= 18;
        this.mp = this.maxMp;
        audio.play('heal');
        this.toast('MP fully restored.', 2.5);
        return 'stay';
      }
      case 'temper': {
        if (this.weaponLevel >= 5) { this.toast('Blade is already tempered to its limit.', 3); return 'stay'; }
        const cost = 40 + this.weaponLevel * 30;
        if (this.crowns < cost) { this.toast(`Need ${cost} crowns to temper.`, 3); return 'stay'; }
        this.crowns -= cost;
        this.weaponLevel++;
        audio.play('crit');
        this.fx.spawnBurst(this.px, this.py + 1.5, this.pz, 18, 0xffb84a, 6, 12);
        this.toast(`Blade tempered (+6 ATK · Level ${this.weaponLevel})!`, 4);
        return 'refresh';
      }
      case 'ending_crown':
        this.showEnding('crown');
        return 'stay';
      case 'ending_stone':
        this.showEnding('stone');
        return 'stay';
    }
    return 'stay';
  }

  private updateDialogue(dt: number) {
    const d = this.dlg;
    if (!d) { this.mode = 'playing'; return; }
    const node: DialogueNode | undefined = d.graph.nodes[d.nodeId];
    if (!node) { this.closeDialogue(); return; }

    if (this.input.pressed.has('circle')) {
      audio.play('back');
      this.closeDialogue();
      return;
    }

    if (!d.showChoices) {
      const p = node.pages[d.pageIndex] || '';
      d.charsShown = Math.min(p.length, d.charsShown + dt * 70);
      if (this.input.pressed.has('cross')) {
        if (d.charsShown < p.length) {
          d.charsShown = p.length;
        } else if (d.pageIndex < node.pages.length - 1) {
          d.pageIndex++;
          d.charsShown = 0;
          audio.play('cursor');
        } else if (node.choices && node.choices.length) {
          d.showChoices = true;
          d.selectedChoice = 0;
          audio.play('cursor');
        } else if (node.next) {
          this.goDialogueNode(node.next);
        } else {
          this.closeDialogue();
        }
      }
    } else {
      const choices = node.choices || [];
      const len = Math.min(5, choices.length);
      if (len > 0) {
        if (this.input.pressed.has('up')) {
          d.selectedChoice = (d.selectedChoice - 1 + len) % len;
          audio.play('cursor');
        }
        if (this.input.pressed.has('down')) {
          d.selectedChoice = (d.selectedChoice + 1) % len;
          audio.play('cursor');
        }
        if (this.input.pressed.has('cross')) {
          const c = choices[d.selectedChoice];
          audio.play('confirm');
          let result: 'close' | 'stay' | 'refresh' = 'stay';
          if (c.action) result = this.runDialogueAction(c.action);
          // If action already closed dialogue or switched mode (rest, ending...), stop handling node transitions
          if (this.mode !== 'dialogue' || !this.dlg) return;
          if (result === 'close' || (c.action === 'close')) {
            this.closeDialogue();
          } else if (c.next) {
            this.goDialogueNode(c.next);
          } else if (result === 'refresh' && this.dlg.npc) {
            // Refresh labels for shop/smith
            const curId = this.dlg.nodeId;
            this.dlg.graph = buildNpcDialogue(this.dlg.npc, this.makeNpcCtx());
            if (this.dlg.graph.nodes[curId]) {
              this.dlg.nodeId = curId;
              this.dlg.showChoices = true;
            }
          } else if (!c.action && !c.next) {
            this.closeDialogue();
          }
        }
      }
    }
  }

  private startPauseMenu() {
    this.pState = this.pState === 'dead' ? 'dead' : 'idle';
    this.moving = false;
    this.menu = { page: 'main', index: 0 };
    this.mode = 'pause';
    audio.play('confirm');
  }

  private openMap() {
    this.moving = false;
    this.mapIndex = Math.max(0, ALL_MARKERS.findIndex((mk) => mk.zoneId === this.zone.id));
    this.mode = 'map';
    audio.play('confirm');
  }

  private buildPauseMenu(): HudMenuState {
    const m = this.menu!;
    const rows: MenuRow[] = [];
    let detailTitle = '';
    const detailLines: string[] = [];
    let footer = 'E CONFIRM   ESC / SPACE BACK';

    const clip = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '.' : s;

    if (m.page === 'main') {
      const cls = CLASS_OPTIONS.find((c) => c.id === this.classId) || CLASS_OPTIONS[0];
      const list = [
        'Weapon & Relic Lore',
        'Wards (Equip up to 2)',
        'Grimoire (Spells)',
        'Chronicle & Quest',
        'Save to Memory Card',
        'Controls & Keys',
        'Resume',
      ];
      list.forEach((l) => rows.push({ label: l }));
      detailTitle = `${cls.label.toUpperCase()} · YEAR 413`;
      detailLines.push(`HP ${Math.ceil(this.hp)}/${this.maxHp} · MP ${this.mp}/${this.maxMp}`);
      detailLines.push(`ST ${Math.round(this.st)}/${this.maxSt}`);
      detailLines.push(`Crowns: ${this.crowns}`);
      detailLines.push(`Weapon: ${WEAPONS[this.weaponId]?.name || this.weaponId}`);
      detailLines.push(`Slots: ${this.equippedWards.map((w) => ARTIFACT_BY_ID[w]?.name || w).join(', ') || 'Empty'}`);
      detailLines.push(`Oath: "${cls.oath}"`);
      footer = 'UP/DOWN CHOOSE · ✕ SELECT · ESC RESUME';
    } else if (m.page === 'equip') {
      // Weapon choice list + lore on owned relics below? Keep clean weapon list
      this.ownedWeapons.forEach((w) => {
        const def = WEAPONS[w];
        rows.push({ label: `${w === this.weaponId ? '*' : ' '} ${clip(def.name, 21)}`, right: `${def.damage}` });
      });
      const curId = this.ownedWeapons[m.index] || this.ownedWeapons[0];
      const wd = WEAPONS[curId];
      const art = ARTIFACT_BY_ID[curId];
      detailTitle = wd.name;
      detailLines.push(`Damage: ${wd.damage + this.weaponLevel * 6} (+${this.weaponLevel * 6} temper)`);
      if (wd.sunblade) detailLines.push('Burns undead: DOUBLE damage!');
      if (wd.windWave) detailLines.push('Swings loose Grey Wind blades!');
      detailLines.push(art?.power || wd.desc);
      detailLines.push(art?.description || wd.desc);
      footer = '✕ EQUIP WEAPON   ESC BACK';
    } else if (m.page === 'wards') {
      const equippable = this.ownedArtifacts.filter((id) => ARTIFACT_BY_ID[id] && !WEAPONS[id]);
      if (equippable.length === 0) {
        rows.push({ label: 'No wards found yet', disabled: true });
      }
      equippable.forEach((id) => {
        const eq = this.equippedWards.includes(id);
        rows.push({ label: `${eq ? '[E] ' : '   '}${clip(ARTIFACT_BY_ID[id].name, 20)}` });
      });
      const curId = equippable[m.index];
      detailTitle = curId ? ARTIFACT_BY_ID[curId].name : 'Empty Reliquary';
      if (curId) {
        const a = ARTIFACT_BY_ID[curId];
        detailLines.push(`Tier: ${a.tier} (${a.type})`);
        detailLines.push(a.power);
        if (WARD_EFFECTS[curId]) detailLines.push('Effect: ' + WARD_EFFECTS[curId]);
        if (a.curse) detailLines.push('Curse: ' + a.curse);
        detailLines.push('Press E to equip / unequip.');
      } else {
        detailLines.push('Explore the 7 ruins from ruins.json. Each holds canonical artifacts and chests.', "Warp to a ruin from the PS1 Debug Bar below, or ride on the King's Road.");
      }
      detailLines.push(`Equipped (${this.equippedWards.length}/2):`, ...this.equippedWards.map((e) => '- ' + (ARTIFACT_BY_ID[e]?.name || e)));
      footer = '✕ EQUIP / UNEQUIP   ESC BACK';
    } else if (m.page === 'spells') {
      const hasTome = this.ownedArtifacts.includes('tome-first-circle');
      SPELL_DEFS.forEach((s) => {
        const locked = s.needsTome && !hasTome;
        const tag = this.spellId === s.id ? '*' : locked ? 'x' : ' ';
        rows.push({ label: `${tag} ${clip(s.name, 21)}`, right: `${s.manaCost}`, disabled: locked });
      });
      const sp = SPELL_DEFS[clamp(m.index, 0, SPELL_DEFS.length - 1)];
      detailTitle = sp.name;
      detailLines.push(`Sphere: ${sp.sphere} · MP cost ${sp.manaCost}`, sp.desc, sp.effect);
      if (sp.needsTome && !hasTome) detailLines.push('Locked: find the Tome of the First Circle in the Third Drawer Vault above Alderhelm.');
      footer = '✕ EQUIPPING GRIMOIRE SPELL   ESC BACK';
    } else if (m.page === 'stats') {
      detailTitle = 'Chronicle & Quest';
      detailLines.push(this.questDescription(), '', `Heroes slain / relics found: ${this.ownedArtifacts.length} of ${17} canonical artifacts.`, `Towns visited: ${this.visitedTowns.length} of 15.`, `Press R to drink a Veil Draught flask (${this.flasks}/${this.maxFlasks})!`);
      rows.push({ label: 'Flasks & Quest Info' });
      this.ownedArtifacts.slice(0, 7).forEach((id) => rows.push({ label: clip(ARTIFACT_BY_ID[id]?.name || id, 23) }));
    } else if (m.page === 'loreItems') {
      detailTitle = 'Relics & Lore';
      detailLines.push('You carry no canonical relics yet. Open chests in the 7 ruins!');
    }

    return {
      title: m.page === 'main' ? 'MENU · START' : m.page === 'equip' ? 'WEAPONS' : m.page === 'wards' ? 'WARDS & RELICS' : m.page === 'spells' ? 'GRIMOIRE' : 'CHRONICLE',
      subtitle: m.page === 'main' ? this.zone.name.toUpperCase() : undefined,
      rows, index: clamp(m.index, 0, Math.max(0, rows.length - 1)), footer,
      detailTitle, detailLines,
    };
  }

  private updatePauseMenu() {
    const m = this.menu;
    if (!m) { this.mode = 'playing'; return; }
    const hudMenu = this.buildPauseMenu();
    const n = hudMenu.rows.length;
    if (this.input.pressed.has('up') || this.input.pressed.has('left')) {
      m.index = (m.index - 1 + n) % Math.max(1, n);
      audio.play('cursor');
    }
    if (this.input.pressed.has('down') || this.input.pressed.has('right')) {
      m.index = (m.index + 1) % Math.max(1, n);
      audio.play('cursor');
    }

    if (this.input.pressed.has('start') || this.input.pressed.has('circle')) {
      audio.play('back');
      if (m.page !== 'main') { m.page = 'main'; m.index = 0; }
      else { this.menu = undefined; this.mode = 'playing'; }
      return;
    }

    if (this.input.pressed.has('cross')) {
      audio.play('confirm');
      if (m.page === 'main') {
        switch (m.index) {
          case 0: m.page = 'equip'; m.index = Math.max(0, this.ownedWeapons.indexOf(this.weaponId)); break;
          case 1: m.page = 'wards'; m.index = 0; break;
          case 2: m.page = 'spells'; m.index = Math.max(0, SPELL_DEFS.findIndex((s) => s.id === this.spellId)); break;
          case 3: m.page = 'stats'; m.index = 0; break;
          case 4: this.saveGame(); this.toast('Chronicle saved to Memory Card.', 3.5); this.menu = undefined; this.mode = 'playing'; break;
          case 5: this.controlsReturn = 'pause'; this.controlsReturn = 'pause'; this.mode = 'controls'; break;
          case 6: this.menu = undefined; this.mode = 'playing'; break;
        }
        return;
      }
      if (m.page === 'equip') {
        const w = this.ownedWeapons[m.index];
        if (w) { this.weaponId = w; audio.play('crit'); }
      } else if (m.page === 'wards') {
        const equippable = this.ownedArtifacts.filter((id) => ARTIFACT_BY_ID[id] && !WEAPONS[id]);
        const id = equippable[m.index];
        if (id) {
          if (this.equippedWards.includes(id)) {
            this.equippedWards = this.equippedWards.filter((x) => x !== id);
          } else {
            if (this.equippedWards.length >= 2) this.equippedWards.shift();
            this.equippedWards.push(id);
          }
          this.recalcStats(false);
        }
      } else if (m.page === 'spells') {
        const sp = SPELL_DEFS[m.index];
        const hasTome = this.ownedArtifacts.includes('tome-first-circle');
        if (sp && (!sp.needsTome || hasTome)) {
          this.spellId = sp.id;
          this.toast(`Grimoire equipped: ${sp.name}`, 3);
        } else {
          audio.play('back');
        }
      }
    }
  }

  private updateMapInput() {
    const total = ALL_MARKERS.length;
    if (this.input.pressed.has('up') || this.input.pressed.has('left')) {
      this.mapIndex = (this.mapIndex - 1 + total) % total;
      audio.play('cursor');
    }
    if (this.input.pressed.has('down') || this.input.pressed.has('right')) {
      this.mapIndex = (this.mapIndex + 1) % total;
      audio.play('cursor');
    }
    if (this.input.pressed.has('map') || this.input.pressed.has('start') || this.input.pressed.has('circle')) {
      audio.play('back');
      this.mode = 'playing';
      return;
    }
    if (this.input.pressed.has('cross')) {
      const mk = ALL_MARKERS[this.mapIndex];
      if (!mk) return;
      // Ride on the King's Road to just outside this marker on the overworld
      const destX = mk.worldX;
      const destZ = mk.worldZ + 34;
      audio.play('confirm');
      this.mode = 'playing';
      this.travelTo('overworld', { x: destX, z: destZ, facing: Math.PI });
      this.toast(`Riding along the roads to ${mk.shortName}...`, 4);
    }
  }

  // -------------------------------------------------------------------------
  // Player Combat & Movement
  // -------------------------------------------------------------------------
  private hasEnoughStamina(cost: number): boolean {
    return this.st >= cost * 0.55 && this.pState !== 'roll' && this.pState !== 'dead';
  }

  private spendStamina(amount: number) {
    this.st = Math.max(0, this.st - amount);
    this.stamDelay = this.classId === 'witch-hunter' ? 0.55 : F_SEC(45);
  }

  private updatePlayer(dt: number) {
    this.stamDelay = Math.max(0, this.stamDelay - dt);
    const witchBonus = this.classId === 'witch-hunter' ? 1.18 : 1;
    if (this.stamDelay <= 0 && this.pState !== 'guard') {
      this.st = Math.min(this.maxSt, this.st + 36 * witchBonus * dt);
    }
    if (this.hasWard('far-lantern')) {
      this.mp = Math.min(this.maxMp, this.mp + dt * 2.4);
    }
    if (this.rollBuffTimer > 0) {
      this.rollBuffTimer -= dt;
      this.hp = Math.min(this.maxHp, this.hp + dt * 1.8);
    }

    // Camera rotation input
    this.camYaw -= this.input.lookX * 2.4 * dt;

    // Lock-on handling
    if (this.input.pressed.has('l1')) {
      if (this.lockTarget && this.lockTarget.hp > 0) {
        this.lockTarget = undefined;
        audio.play('back');
      } else {
        this.lockTarget = this.findLockTarget();
        if (this.lockTarget) audio.play('confirm');
      }
    }
    if (this.lockTarget && (this.lockTarget.hp <= 0 || Math.hypot(this.lockTarget.x - this.px, this.lockTarget.z - this.pz) > 65)) {
      this.lockTarget = undefined;
    }

    // Global movement intent (camera-relative)
    const mx = this.input.effMoveX, my = this.input.effMoveY;
    const fwdX = Math.sin(this.camYaw), fwdZ = Math.cos(this.camYaw);
    // Screen right vector for camera looking along (fwdX, fwdZ) is (-fwdZ, fwdX)
    const rightX = -fwdZ, rightZ = fwdX;
    let moveX = fwdX * my + rightX * mx;
    let moveZ = fwdZ * my + rightZ * mx;
    const mLen = Math.hypot(moveX, moveZ);
    if (mLen > 1e-4) { moveX /= mLen; moveZ /= mLen; }
    const hasMove = mLen > 0.12;

    // Damage cooldown on hurt grace frames (avoid double hits same frame)
    this.pTime += dt;

    // State machine transitions from inputs
    if (this.pState === 'dead') {
      this.moving = false;
      return;
    }

    if (this.pState === 'idle' || this.pState === 'guard') {
      // Attack (Square)
      if (this.input.pressed.has('square') && this.hasEnoughStamina(ATTACK_COST)) {
        this.startAttack(0);
      } else if (this.input.pressed.has('circle') && this.hasEnoughStamina(ROLL_COST)) {
        this.startRoll(moveX, moveZ, hasMove);
      } else if (this.input.pressed.has('flask') && this.flasks > 0 && this.hp < this.maxHp - 1) {
        this.pState = 'cast';
        this.pTime = 0;
        this.pDur = 0.45;
        this.pSpellId = '__flask';
      } else if (this.input.pressed.has('r1')) {
        this.tryCastSpell();
      } else if (this.input.held.has('triangle') && this.st > 2) {
        this.pState = 'guard';
      } else if (this.pState === 'guard' && (!this.input.held.has('triangle') || this.st <= 1)) {
        this.pState = 'idle';
      }
    } else if (this.pState === 'attack') {
      // Combo chaining & roll cancel late
      if (this.input.pressed.has('square') && this.pTime > 0.2) this.comboQueued = true;
      if (this.pTime > 0.26 && this.input.pressed.has('circle') && this.st >= ROLL_COST) {
        this.startRoll(moveX, moveZ, hasMove);
      }
    }

    // State progression & movement
    this.moving = false;
    let vx = 0, vz = 0;

    if (this.pState === 'idle' || this.pState === 'guard') {
      const baseSpd = this.zone.kind === 'overworld' ? 6.8 : 5.6;
      const bootsMul = this.hasWard('boots-traveler') && this.zone.kind === 'overworld' ? 1.25 : 1;
      const sprintMul = this.input.keyDown('ShiftLeft') || this.input.keyDown('ShiftRight') ? 1.38 : 1;
      const guardMul = this.pState === 'guard' ? 0.42 : 1;
      const spd = baseSpd * bootsMul * sprintMul * guardMul;
      if (hasMove) {
        vx = moveX * spd; vz = moveZ * spd;
        this.moving = true;
        if (this.pState !== 'guard') {
          const targetFacing = this.lockTarget
            ? Math.atan2(this.lockTarget.x - this.px, this.lockTarget.z - this.pz)
            : Math.atan2(moveX, moveZ);
          this.facing = turnToward(this.facing, targetFacing, dt * 14);
        }
      }
      if (this.lockTarget) {
        const lf = Math.atan2(this.lockTarget.x - this.px, this.lockTarget.z - this.pz);
        this.facing = turnToward(this.facing, lf, dt * 10);
      }
    } else if (this.pState === 'attack') {
      // Forward lunge in first 0.18s
      const lunge = this.pTime < 0.2 ? (this.comboIndex === 2 ? 8 : 6) : 0;
      vx = Math.sin(this.facing) * lunge;
      vz = Math.cos(this.facing) * lunge;

      const hitAt = this.comboIndex === 2 ? 0.22 : 0.15;
      if (!this.attackDidHit && this.pTime >= hitAt) {
        this.attackDidHit = true;
        this.performSwordStrike();
      }
      if (this.pTime >= this.pDur) {
        if (this.comboQueued && this.comboIndex < 2 && this.st >= ATTACK_COST * 0.5) {
          this.startAttack(this.comboIndex + 1);
        } else {
          this.pState = 'idle';
          this.pTime = 0;
        }
      }
    } else if (this.pState === 'roll') {
      const t = this.pTime / F_SEC(ALD_ROLL_DURATION);
      const spd = (26 - t * 14) * (this.hasWard('wardens-horn') ? 1.2 : 1);
      vx = this.rollDirX * spd;
      vz = this.rollDirZ * spd;
      this.moving = true;
      this.walkDist += spd * dt * 0.6;
      if (this.pTime >= F_SEC(ALD_ROLL_DURATION)) {
        this.pState = 'idle';
        this.pTime = 0;
      }
    } else if (this.pState === 'cast') {
      const spd = hasMove ? 2.0 : 0;
      if (hasMove) {
        vx = moveX * spd; vz = moveZ * spd;
        this.moving = true;
      }
      if (this.pTime >= this.pDur) {
        const sp = this.pSpellId;
        this.pState = 'idle';
        this.pTime = 0;
        this.pSpellId = undefined;
        if (sp === '__flask') {
          this.flasks--;
          const healAmt = this.hasWard('hearthstone-hesta') ? 75 : 45;
          this.hp = Math.min(this.maxHp, this.hp + healAmt);
          if (this.hasWard('grey-lamp')) this.mp = Math.min(this.maxMp, this.mp + 20);
          this.healFlash = 1;
          audio.play('heal');
          this.fx.spawnBurst(this.px, this.py + 1, this.pz, 22, 0x88ffc8, 5, 5);
        } else if (sp) {
          this.castSpellEffect(sp);
        }
      }
    } else if (this.pState === 'hurt') {
      vx = this.rollDirX * 6 * Math.max(0, 1 - this.pTime * 3);
      vz = this.rollDirZ * 6 * Math.max(0, 1 - this.pTime * 3);
      if (this.pTime >= this.pDur) {
        this.pState = 'idle';
        this.pTime = 0;
      }
    }

    this.moveActorWithCollision('player', vx, vz, dt);
    if (this.moving && this.pState !== 'roll') {
      const stepDist = Math.hypot(vx, vz) * dt;
      this.walkDist += stepDist;
      this.footstepsDist += stepDist;
      if (this.footstepsDist > 1.25) {
        this.footstepsDist = 0;
        audio.play('step');
      }
    }

    // Personal lantern light intensity
    const inDark = this.zone.kind === 'dungeon';
    const farLight = this.hasWard('far-lantern');
    this.playerLantern.intensity = inDark ? (farLight ? 28 : 11) : (farLight ? 9 : 3);
    this.playerLantern.distance = inDark ? (farLight ? 30 : 17) : 12;
    this.playerLantern.position.set(this.px, this.py + 3.2, this.pz);

    // Update hero sprite position
    this.heroSprite.root.position.set(this.px, this.py, this.pz);
  }

  private pSpellId: string | undefined = undefined;

  private startAttack(combo: number) {
    this.pState = 'attack';
    this.comboIndex = combo;
    this.pTime = 0;
    this.pDur = combo === 2 ? 0.52 : 0.38;
    this.attackDidHit = false;
    this.comboQueued = false;
    this.spendStamina(ATTACK_COST * (combo === 2 ? 1.2 : 1));

    // Auto-face nearest enemy in front within 8 units for responsive melee hits
    let bestE: EnemyRt | null = this.lockTarget && this.lockTarget.hp > 0 ? this.lockTarget : null;
    let bestD = 11;
    for (const e of this.enemies) {
      if (e.hp <= 0) continue;
      const dx = e.x - this.px, dz = e.z - this.pz;
      const d = Math.hypot(dx, dz);
      if (d < bestD) {
        const ang = Math.atan2(dx, dz);
        if (Math.abs(angleDiff(ang, this.facing)) < 1.3 || d < 4) {
          bestE = e; bestD = d;
        }
      }
    }
    if (bestE) this.facing = Math.atan2(bestE.x - this.px, bestE.z - this.pz);
  }

  private startRoll(mx: number, mz: number, hasMove: boolean) {
    this.pState = 'roll';
    this.pTime = 0;
    const costMul = (this.hasWard('wardens-horn') ? 0.7 : 1) * (this.flags.wardenTrained ? 0.8 : 1);
    this.spendStamina(ROLL_COST * costMul);
    if (hasMove) {
      this.rollDirX = mx; this.rollDirZ = mz;
    } else {
      this.rollDirX = Math.sin(this.facing); this.rollDirZ = Math.cos(this.facing);
    }
    this.facing = Math.atan2(this.rollDirX, this.rollDirZ);
    audio.play('roll');
  }

  private playerInvulnerable(): boolean {
    if (this.pState !== 'roll') return false;
    const remaining = ALD_ROLL_DURATION - (this.pTime * 60);
    return remaining > ALD_ROLL_IFRAME_LAST && remaining <= ALD_ROLL_IFRAME_FIRST;
  }

  private performSwordStrike() {
    const weapon = WEAPONS[this.weaponId] || WEAPONS['iron-sword'];
    const sunblade = !!weapon.sunblade;
    const fx = Math.sin(this.facing), fz = Math.cos(this.facing);

    this.fx.spawnSlash(this.px, this.py + 2.0, this.pz, this.facing, this.comboIndex, sunblade);
    audio.play(this.comboIndex === 2 ? 'swingHeavy' : 'swing');
    if (sunblade) {
      this.fx.spawnGlow(this.px + fx * 1.5, this.py + 2.0, this.pz + fz * 1.5, 0xffd86c, 4, 0.3);
    }

    const reach = 5.2 * (this.hasWard('brams-lantern') ? 1.2 : 1) + (this.comboIndex === 2 ? 1.4 : 0);
    let hitAny = false;

    for (const e of this.enemies) {
      if (e.hp <= 0) continue;
      if (e.isBoss && !this.bossActive) continue;
      const dx = e.x - this.px, dz = e.z - this.pz;
      const d = Math.hypot(dx, dz);
      const targetR = e.isBoss ? 2.9 : e.arche.kind === 'hound' ? 1.5 : 1.8;
      if (d > reach + targetR) continue;
      const dot = d > 0.01 ? (dx * fx + dz * fz) / d : 1;
      if (dot < (this.comboIndex === 2 ? 0.15 : 0.3) && d > 1.8) continue;

      const isCounter = e.state === 'recover';
      let dmg = this.weaponDamageBase() + this.weaponLevel * 6;
      if (this.classId === 'witch-hunter') dmg *= 1.15;
      if (this.hasWard('iron-crown')) dmg *= 1.15;
      if (this.comboIndex === 2) dmg *= 1.4;
      if (isCounter) dmg *= 1.5;
      if (sunblade && e.arche.undead) dmg *= 2;
      if (this.hasWard('sunken-bell') && e.arche.undead) dmg *= 1.25;
      dmg = Math.round(dmg);

      this.damageEnemy(e, dmg, isCounter ? 'CRIT' : undefined);
      // Knockback push
      const kb = e.isBoss ? 1.2 : 4.5;
      e.knockX += (dx / (d || 1)) * kb;
      e.knockZ += (dz / (d || 1)) * kb;
      hitAny = true;
    }

    // Snapped Bow grey-wind slash wave (ranged bonus!)
    if (weapon.windWave) {
      this.spawnProjectile('windwave', this.px + fx * 1.5, this.py + 1.8, this.pz + fz * 1.5,
        fx * 30, 0, fz * 30, true, 20, 0xb8ffe0, 0.5, 2.6);
    }

    if (hitAny) {
      this.hitstop = F_SEC(ALD_HITSTOP_FRAMES) * (this.comboIndex === 2 ? 1.5 : 1);
      this.camShake = this.comboIndex === 2 ? 0.35 : 0.2;
    }
  }

  private tryCastSpell() {
    const sp = SPELL_DEFS.find((s) => s.id === this.spellId) || SPELL_DEFS[0];
    const unlocked = !sp.needsTome || this.ownedArtifacts.includes('tome-first-circle');
    if (!unlocked) { this.toast('Find the Tome of the First Circle to unlock this sphere spell.', 3); audio.play('back'); return; }
    let cost = sp.manaCost;
    if (this.classId === 'paladin' && sp.id === 'sunlance') cost = Math.ceil(cost * 0.75);
    if (this.hasWard('mournstone')) cost = Math.ceil(cost * 0.5);
    if (this.mp < cost) { this.toast('Not enough MP! Rest at a Far Lantern or use a Salt Tincture.', 3); audio.play('back'); return; }
    this.mp -= cost;
    this.pState = 'cast';
    this.pTime = 0;
    this.pDur = 0.38;
    this.pSpellId = sp.id;
    this.fx.spawnGlow(this.px, this.py + 1.8, this.pz, sp.color, 3.5, 0.4);
    audio.play('magic');
  }

  private castSpellEffect(spId: string) {
    const fx = Math.sin(this.facing), fz = Math.cos(this.facing);
    const dmgMul = this.hasWard('mournstone') ? 1.6 : 1;
    if (spId === 'veil-of-the-still-lake') {
      this.hp = Math.min(this.maxHp, this.hp + 46);
      this.healFlash = 1;
      audio.play('heal');
      this.fx.spawnBurst(this.px, this.py + 1, this.pz, 30, 0x7ad8ff, 6, 3);
      this.addFloater(this.px, this.py + 3, this.pz, '+46 HP', '#8cf0ff');
    } else if (spId === 'word-of-the-bound-seal') {
      audio.play('lantern');
      this.fx.spawnBurst(this.px, this.py + 0.5, this.pz, 50, 0xc8b8ff, 14, 2);
      for (const e of this.enemies) {
        if (e.hp <= 0) continue;
        if (Math.hypot(e.x - this.px, e.z - this.pz) < 22) {
          e.bound = 3.0;
          e.state = 'idle';
          e.stateTime = 0;
          this.fx.spawnGlow(e.x, e.y + 1.2, e.z, 0xb8a4ff, 4, 0.8);
        }
      }
      this.toast('Word of the Bound Seal: nearby foes held for 3s!', 3);
    } else if (spId === 'hand-of-the-inferno') {
      let dirX = fx, dirZ = fz;
      const tgt = this.lockTarget || this.findNearestEnemy(35);
      if (tgt) {
        const a = Math.atan2(tgt.x - this.px, tgt.z - this.pz);
        this.facing = a;
        dirX = Math.sin(a); dirZ = Math.cos(a);
      }
      this.spawnProjectile('fireball', this.px + dirX * 1.5, this.py + 1.9, this.pz + dirZ * 1.5,
        dirX * 34, 0, dirZ * 34, true, Math.round(34 * dmgMul), 0xff6a2a, 0.9, 7.5);
    } else {
      // Sunlance
      let dirX = fx, dirZ = fz;
      const tgt = this.lockTarget || this.findNearestEnemy(42);
      if (tgt) {
        const a = Math.atan2(tgt.x - this.px, tgt.z - this.pz);
        this.facing = a;
        dirX = Math.sin(a); dirZ = Math.cos(a);
      }
      const extra = this.classId === 'paladin' ? 1.25 : 1;
      this.spawnProjectile('sunlance', this.px + dirX * 1.4, this.py + 2.0, this.pz + dirZ * 1.4,
        dirX * 46, 0, dirZ * 46, true, Math.round(28 * extra * dmgMul), 0xffe27a, 0.7, 2.5);
    }
  }

  private findNearestEnemy(maxDist: number): EnemyRt | undefined {
    let best: EnemyRt | undefined;
    let bd = maxDist;
    for (const e of this.enemies) {
      if (e.hp <= 0 || (e.isBoss && !this.bossActive)) continue;
      const d = Math.hypot(e.x - this.px, e.z - this.pz);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  private findLockTarget(): EnemyRt | undefined {
    let best: EnemyRt | undefined;
    let bestScore = 99999;
    for (const e of this.enemies) {
      if (e.hp <= 0 || (e.isBoss && !this.bossActive)) continue;
      const dx = e.x - this.px, dz = e.z - this.pz;
      const d = Math.hypot(dx, dz);
      if (d > 52) continue;
      const ang = Math.atan2(dx, dz);
      const off = Math.abs(angleDiff(ang, this.camYaw));
      const score = d + off * 12;
      if (score < bestScore) { bestScore = score; best = e; }
    }
    return best;
  }

  private damagePlayer(rawDmg: number, fromX: number, fromZ: number) {
    if (this.pState === 'dead' || this.mode !== 'playing') return;
    if (this.playerInvulnerable()) {
      this.st = Math.min(this.maxSt, this.st + 8);
      this.addFloater(this.px, this.py + 3.2, this.pz, 'DODGE', '#9fe8ff');
      audio.play('roll');
      return;
    }
    let dmg = rawDmg;
    // Guard check (frontal guard reduces damage by GUARD_DAMAGE_PERCENT% taken -> keep 20% damage per repo)
    const angToHit = Math.atan2(fromX - this.px, fromZ - this.pz);
    const inFront = Math.abs(angleDiff(angToHit, this.facing)) < 1.45;
    if (this.pState === 'guard' && inFront && this.st >= 6) {
      dmg = dmg * (GUARD_DAMAGE_PERCENT / 100);
      const gCost = GUARD_COST * (this.hasWard('rune-of-aldur') ? 0.7 : 1);
      this.st = Math.max(0, this.st - gCost);
      this.stamDelay = F_SEC(60);
      audio.play('block');
      this.fx.spawnHitSpark(this.px + Math.sin(this.facing) * 1.2, this.py + 1.8, this.pz + Math.cos(this.facing) * 1.2, 0x9fd0ff);
      this.camShake = 0.2;
      if (this.st < 3) {
        this.pState = 'hurt'; this.pTime = 0; this.pDur = 0.5;
      }
    } else {
      audio.play('hurt');
      this.pState = 'hurt';
      this.pTime = 0;
      this.pDur = 0.32;
      const kx = this.px - fromX, kz = this.pz - fromZ;
      const kd = Math.hypot(kx, kz) || 1;
      this.rollDirX = kx / kd; this.rollDirZ = kz / kd;
      this.hurtFlash = 1;
      this.camShake = 0.45;
    }
    if (this.hasWard('amulet-solvar')) dmg *= 0.85;
    dmg = Math.max(1, Math.round(dmg));
    this.hurtHp = Math.max(this.hurtHp || this.hp, this.hp);
    this.hurtTrailTimer = 0.9;
    this.hp = Math.max(0, this.hp - dmg);
    this.addFloater(this.px, this.py + 3, this.pz, `-${dmg}`, '#ff7d75');

    if (this.hp <= 0) {
      this.pState = 'dead';
      this.pTime = 0;
      this.deadTimer = 0;
      this.bossActive = false;
      audio.play('death');
      audio.setAmbientMode('menu');
    }
  }

  private deadTimer = 0;

  private damageEnemy(e: EnemyRt, dmg: number, critTag?: string) {
    if (e.hp <= 0) return;
    e.hp = Math.max(0, e.hp - dmg);
    e.tintFlash = 1;
    e.aggro = true;
    this.fx.spawnHitSpark(e.x, e.y + (e.isBoss ? 3.4 : 1.8), e.z, critTag ? 0xffd050 : 0xffa860);
    this.addFloater(e.x, e.y + (e.isBoss ? 5.5 : 3.2), e.z, critTag ? `${dmg}!` : String(dmg), critTag ? '#ffd85a' : '#fff3d0');
    audio.play(critTag ? 'crit' : 'hit');

    if (e.hp <= 0) {
      this.killEnemy(e);
    } else if (!e.isBoss || critTag) {
      // Heavy bosses only stagger on big counter blows; wights/sentinels flinch
      const highPoise = e.arche.id === 'corrupted-warden' || e.arche.id === 'grey-wight';
      if (!highPoise || critTag) {
        e.state = 'hurt';
        e.stateTime = 0;
        e.stateDur = 0.26;
      }
    }
  }

  private killEnemy(e: EnemyRt) {
    e.state = 'dead';
    e.stateTime = 0;
    e.moving = false;
    const [lo, hi] = e.arche.coins;
    const coins = Math.round((lo + Math.random() * (hi - lo)) * (e.levelScale || 1));
    this.crowns += coins;
    if (this.hasWard('amulet-solvar') && e.arche.undead) this.hp = Math.min(this.maxHp, this.hp + 6);
    this.fx.spawnBurst(e.x, e.y + 1.4, e.z, 30, e.arche.undead ? 0xd8d0b8 : 0xb83838, 7, 14);
    this.addFloater(e.x, e.y + 4.2, e.z, `+${coins} CROWNS`, '#ffd86e');
    if (e.rec) e.rec.state = 'dead';
    if (this.lockTarget === e) this.lockTarget = undefined;

    if (e.isBoss) {
      this.bossSlain = true;
      this.flags.bossSlain = true;
      this.bossActive = false;
      this.hitstop = 0.35;
      this.camShake = 1.0;
      this.vanquishedTimer = 3.2;
      this.itemPopup = undefined;
      this.fx.spawnBurst(e.x, e.y + 3, e.z, 120, 0xb8ffe0, 12, 8);
      audio.play('vanquished');
      audio.setAmbientMode('dungeon');
      this.questUpdateAfterBoss();
      this.saveGame();
    }
  }

  private questUpdateAfterBoss() {
    this.toast('The Grey Crown shatters — approach the far south dais to claim your fate!', 8);
  }

  private addFloater(x: number, y: number, z: number, text: string, color: string) {
    if (this.floaters.length > 40) this.floaters.shift();
    this.floaters.push({ x, y, z, vy: 3.5, text, color, life: 1.1 });
  }

  // -------------------------------------------------------------------------
  // Collision helper shared by player & enemies
  // -------------------------------------------------------------------------
  private tryMove(pos: { x: number; z: number }, vx: number, vz: number, dt: number, radius: number) {
    const zone = this.zone;
    const canS = zone.canStand || (() => true);
    const nx = pos.x + vx * dt, nz = pos.z + vz * dt;
    if (canS(nx, nz)) {
      pos.x = nx; pos.z = nz;
    } else {
      if (canS(nx, pos.z)) pos.x = nx;
      if (canS(pos.x, nz)) pos.z = nz;
    }
    zone.collision.resolve(pos, radius);
    pos.x = clamp(pos.x, zone.bounds.minX, zone.bounds.maxX);
    pos.z = clamp(pos.z, zone.bounds.minZ, zone.bounds.maxZ);
  }

  private moveActorWithCollision(who: 'player' | EnemyRt, vx: number, vz: number, dt: number) {
    if (who === 'player') {
      const p = { x: this.px, z: this.pz };
      this.tryMove(p, vx, vz, dt, 1.05);
      this.px = p.x; this.pz = p.z;
      this.py = this.zone.heightAt(this.px, this.pz);
    } else {
      const p = { x: who.x, z: who.z };
      this.tryMove(p, vx, vz, dt, who.isBoss ? 2.4 : 1.2);
      // Keep boss leashed to its cathedral during fight
      if (who.isBoss && this.zone.bossSpawn) {
        const dx = p.x - this.zone.bossSpawn.x, dz = p.z - this.zone.bossSpawn.z;
        const d = Math.hypot(dx, dz);
        const maxR = 42;
        if (d > maxR) {
          p.x = this.zone.bossSpawn.x + (dx / d) * maxR;
          p.z = this.zone.bossSpawn.z + (dz / d) * maxR;
        }
      }
      who.x = p.x; who.z = p.z;
      who.y = this.zone.heightAt(who.x, who.z);
    }
  }

  // -------------------------------------------------------------------------
  // Spawning & Enemy AI
  // -------------------------------------------------------------------------
  private createEnemyFromArche(archeId: string, x: number, z: number, levelScale = 1, rec?: SpawnRecord): EnemyRt {
    const isBoss = archeId === 'boss';
    const arche: EnemyArchetype = isBoss ? {
      id: 'boss', name: 'The Crowned Lich', kind: 'boss', tex: 'boss_atlas',
      height: 5.8, widthScale: 1, hp: 950, speed: 4.4, damage: 24,
      aggroRange: 70, attackRange: 8.2, windupSec: 1.05, recoverSec: 1.1, cooldownSec: 0.7,
      undead: true, coins: [200, 300],
      lore: 'The dead lord of Velmora who gathers the banners of the fallen beneath a grey crown of bone.',
    } : (ENEMY_ARCHETYPES[archeId] || ENEMY_ARCHETYPES['hollow-sentinel']);

    const scaleMul = isBoss ? 1 : (levelScale > 1.25 ? 1.08 : 1);
    const maxHp = Math.round(arche.hp * levelScale);
    const e: EnemyRt = {
      uid: this.uidCounter++, arche, rec,
      x, y: this.zone.heightAt(x, z), z,
      facing: Math.random() * Math.PI * 2,
      hp: maxHp, maxHp,
      state: 'idle', stateTime: 0, stateDur: 1,
      cooldown: 0.5 + Math.random() * 0.8,
      walkDist: 0, moving: false,
      knockX: 0, knockZ: 0,
      homeX: x, homeZ: z,
      aggro: false, bound: 0, tintFlash: 0,
      isBoss, scaleMul, levelScale,
    };

    if (arche.kind === 'hound') {
      e.hound = createWolfModel(arche.tex === 'hound_ash');
      const s = (arche.height / 1.5) * scaleMul;
      e.hound.root.scale.setScalar(s * 0.85);
      e.hound.root.position.set(x, e.y, z);
      this.enemyGroup.add(e.hound.root);
    } else if (isBoss) {
      e.sprite = new Billboarding(this.assets, 'boss_atlas', 'boss', arche.height * ((79 / 82)), arche.height);
      e.sprite.root.position.set(x, e.y, z);
      this.enemyGroup.add(e.sprite.root);
    } else {
      const h = arche.height * scaleMul;
      const ratio = 68 / 132;
      e.sprite = new Billboarding(this.assets, arche.tex, 'enemy', h * ratio, h);
      if (arche.ghostly) {
        e.sprite.hoverBase = 0.45;
        e.sprite.mat.opacity = 0.82;
      }
      e.sprite.root.position.set(x, e.y, z);
      this.enemyGroup.add(e.sprite.root);
    }
    return e;
  }

  private spawnNearbyEnemies(forceInitial = false) {
    const activateDist = this.zone.kind === 'overworld' ? 105 : 165;
    for (const rec of this.spawnRecords) {
      if (rec.state !== 'dormant') continue;
      const d = Math.hypot(rec.def.x - this.px, rec.def.z - this.pz);
      if (d < activateDist || forceInitial && this.zone.kind !== 'overworld' && d < 220) {
        const e = this.createEnemyFromArche(rec.def.archetype, rec.def.x, rec.def.z, rec.def.levelScale || 1, rec);
        rec.state = 'active';
        rec.enemy = e;
        this.enemies.push(e);
      }
    }
  }

  private updateEnemies(dt: number) {
    // Overworld streaming of enemies around player
    this.spawnTickTimer -= dt;
    if (this.spawnTickTimer <= 0) {
      this.spawnTickTimer = 0.6;
      this.spawnNearbyEnemies(false);
      // Despawn distant non-aggro overworld foes back to dormant pool
      if (this.zone.kind === 'overworld') {
        for (const rec of this.spawnRecords) {
          if (rec.state === 'active' && rec.enemy && rec.enemy.hp > 0 && !rec.enemy.aggro) {
            if (Math.hypot(rec.enemy.x - this.px, rec.enemy.z - this.pz) > 175) {
              disposeActorVisuals(rec.enemy);
              this.enemies = this.enemies.filter((x) => x !== rec.enemy);
              rec.enemy = undefined;
              rec.state = 'dormant';
            }
          }
        }
      }
    }

    const n = this.enemies.length;
    for (let i = 0; i < n; i++) {
      const e = this.enemies[i];
      e.stateTime += dt;
      e.tintFlash = Math.max(0, e.tintFlash - dt * 6);
      e.cooldown = Math.max(0, e.cooldown - dt);

      if (e.state === 'dead') {
        e.moving = false;
        e.y = this.zone.heightAt(e.x, e.z);
        this.syncEnemyVisual(e);
        continue;
      }

      if (e.bound > 0) {
        e.bound -= dt;
        e.moving = false;
        if (Math.random() < dt * 6) this.fx.spawnGlow(e.x, e.y + 1.5, e.z, 0xb8a4ff, 2, 0.35);
        this.syncEnemyVisual(e);
        continue;
      }

      // Knockback decay (apply_knockback from game.c multiplies by 3/4 per frame)
      const kx = e.knockX, kz = e.knockZ;
      e.knockX *= Math.pow(0.75, dt * 60);
      e.knockZ *= Math.pow(0.75, dt * 60);

      const dx = this.px - e.x, dz = this.pz - e.z;
      const dist = Math.hypot(dx, dz);
      const playerAlive = this.pState !== 'dead';

      let vx = 0, vz = 0;
      e.moving = false;

      if (e.isBoss && !this.bossActive) {
        // Dormant on dais until Fog Gate crossed
        e.moving = false;
      } else if (e.state === 'idle' || e.state === 'chase') {
        if (playerAlive && (dist < e.arche.aggroRange || e.aggro)) {
          e.aggro = true;
          const leashDist = Math.hypot(e.x - e.homeX, e.z - e.homeZ);
          if (this.zone.kind === 'overworld' && leashDist > 95 && dist > 35) {
            // Return home
            const ha = Math.atan2(e.homeX - e.x, e.homeZ - e.z);
            e.facing = turnToward(e.facing, ha, dt * 5);
            vx = Math.sin(e.facing) * e.arche.speed * 0.6;
            vz = Math.cos(e.facing) * e.arche.speed * 0.6;
            e.moving = true;
            if (leashDist < 8) e.aggro = false;
          } else if (dist > e.arche.attackRange * 0.85) {
            const spd = e.arche.speed * (e.isBoss && e.hp < e.maxHp * 0.5 ? 1.25 : 1);
            const desiredA = Math.atan2(dx, dz);
            e.facing = turnToward(e.facing, desiredA, dt * 6);
            const moveA = this.zone.kind === 'overworld' && leashDist > 40 ? Math.atan2(e.homeX - e.x, e.homeZ - e.z) : e.facing;
            vx = Math.sin(moveA) * spd;
            vz = Math.cos(moveA) * spd;
            // Avoid obstacle clustering by small separation handled below
            e.moving = true;
          } else {
            // In attack range — turn to player & strike if cooled down
            const desiredA = Math.atan2(dx, dz);
            e.facing = turnToward(e.facing, desiredA, dt * 7);
            if (e.cooldown <= 0) {
              // Boss attack selector
              if (e.isBoss) {
                const r = Math.random();
                const phase2 = e.hp <= e.maxHp * 0.5;
                if (dist > 14 || (phase2 && r < 0.3)) {
                  e.state = 'windup'; e.stateDur = 0.9; e.stateTime = 0;
                  e.arche = { ...e.arche, windupSec: 0.9 };
                  (e as EnemyRt & { specialMove?: string }).specialMove = 'cast';
                } else if (phase2 && (e.ringCooldown || 0) <= 0 && r < 0.55) {
                  (e as EnemyRt & { specialMove?: string }).specialMove = 'ring';
                  e.state = 'windup'; e.stateDur = 1.15; e.stateTime = 0;
                  e.ringCooldown = 6.5;
                  audio.play('roar');
                } else {
                  (e as EnemyRt & { specialMove?: string }).specialMove = 'melee';
                  e.state = 'windup'; e.stateDur = e.arche.windupSec; e.stateTime = 0;
                }
              } else {
                e.state = 'windup'; e.stateDur = e.arche.windupSec; e.stateTime = 0;
              }
              e.stateTime = 0;
              e.moving = false;
            }
          }
        } else {
          // Gentle idle wander near home
          const wx = e.homeX - e.x, wz = e.homeZ - e.z;
          if (Math.hypot(wx, wz) > 8) {
            const ha = Math.atan2(wx, wz);
            e.facing = turnToward(e.facing, ha, dt * 3);
            vx = Math.sin(e.facing) * e.arche.speed * 0.4;
            vz = Math.cos(e.facing) * e.arche.speed * 0.4;
            e.moving = true;
          }
        }
      } else if (e.state === 'windup') {
        // Track player early in windup, lock aim in final frames (ENEMY_AIM_LOCK_FRAMES)
        const rem = e.stateDur - e.stateTime;
        if (rem > 0.24) {
          const desiredA = Math.atan2(dx, dz);
          e.facing = turnToward(e.facing, desiredA, dt * 5);
        }
        e.moving = false;
        if (e.stateTime >= e.stateDur) {
          const spMove = (e as EnemyRt & { specialMove?: string }).specialMove;
          e.state = 'attack';
          e.stateTime = 0;
          e.stateDur = 0.24;
          e.attackDidHit = false;
          if (spMove === 'cast') {
            e.stateDur = 0.5;
            audio.play('magic');
          } else if (spMove === 'ring') {
            e.stateDur = 0.5;
            this.spawnRing(e.x, e.y, e.z, 30, 2.6, 24);
            audio.play('bossSting');
          } else {
            // Melee strike lunge
            audio.play(e.isBoss ? 'swingHeavy' : 'swing');
            if (e.isBoss) {
              this.fx.spawnSlash(e.x, e.y + 2.5, e.z, e.facing, 2, false);
              this.camShake = Math.max(this.camShake, 0.25);
            }
          }
        }
      } else if (e.state === 'attack') {
        const spMove = (e as EnemyRt & { specialMove?: string }).specialMove;
        const fx = Math.sin(e.facing), fz = Math.cos(e.facing);
        if (!spMove || spMove === 'melee') {
          const lungeSpeed = e.arche.kind === 'hound' ? 15 : e.isBoss ? 14 : 7;
          if (e.stateTime < 0.14) { vx = fx * lungeSpeed; vz = fz * lungeSpeed; e.moving = true; }
          if (!e.attackDidHit && e.stateTime >= 0.04) {
            e.attackDidHit = true;
            const reach = e.arche.attackRange * (e.isBoss ? 1.25 : 1) + 1.0;
            if (dist < reach && playerAlive) {
              const angToP = Math.atan2(dx, dz);
              const cone = e.isBoss ? 1.4 : 1.05;
              if (Math.abs(angleDiff(angToP, e.facing)) < cone) {
                const dmg = e.arche.damage * Math.min(2.2, Math.sqrt(e.levelScale));
                this.damagePlayer(dmg, e.x, e.z);
              }
            }
          }
        } else if (spMove === 'cast' && !e.attackDidHit) {
          e.attackDidHit = true;
          // Boss soul volley: 3 soul orbs toward player
          const baseA = Math.atan2(dx, dz);
          for (const off of [-0.28, 0, 0.28]) {
            const a = baseA + off;
            this.spawnProjectile('soul', e.x + Math.sin(a) * 2.5, e.y + 3.2, e.z + Math.cos(a) * 2.5,
              Math.sin(a) * 17, 0, Math.cos(a) * 17, false, 19, 0x96ffd0, 0.8, 0);
          }
          audio.play('magic');
        }
        if (e.stateTime >= e.stateDur) {
          e.state = 'recover';
          e.stateTime = 0;
          e.stateDur = e.arche.recoverSec;
          (e as EnemyRt & { specialMove?: string }).specialMove = undefined;
        }
      } else if (e.state === 'recover') {
        e.moving = false;
        if (e.stateTime >= e.stateDur) {
          e.state = 'chase';
          e.stateTime = 0;
          e.cooldown = e.arche.cooldownSec;
        }
      } else if (e.state === 'hurt') {
        if (e.stateTime >= e.stateDur) {
          e.state = 'chase';
          e.stateTime = 0;
        }
      }

      // Soft separation between non-boss enemies so they don't stack in one spot
      if (e.hp > 0) {
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const o = this.enemies[j];
          if (o.hp <= 0) continue;
          const ox = e.x - o.x, oz = e.z - o.z;
          const od = Math.hypot(ox, oz);
          const minD = e.isBoss || o.isBoss ? 5.0 : 2.3;
          if (od > 0.001 && od < minD) {
            vx += (ox / od) * (minD - od) * 5;
            vz += (oz / od) * (minD - od) * 5;
          }
        }
      }

      this.moveActorWithCollision(e, vx + kx * 3, vz + kz * 3, dt);
      if (e.moving) {
        e.walkDist += Math.hypot(vx, vz) * dt;
        if (e.isBoss && Math.random() < dt * 4) {
          this.fx.spawnBurst(e.x, e.y + 0.2, e.z, 1, 0x8affc8, 1.2, 1);
        }
      }

      // Boss phase 2 trigger & summon wraiths
      if (e.isBoss && this.bossActive && !e.summonedMinions && e.hp <= e.maxHp * 0.5) {
        e.summonedMinions = true;
        e.ringCooldown = 1.5;
        audio.play('roar');
        this.camShake = 0.8;
        this.showBanner('THE GREY CROWN WAKES', 'THE BANNERS OF THE FALLEN GATHER', 3.2);
        for (const [ox, oz] of [[-14, 8], [14, 8], [0, -16]]) {
          const m = this.createEnemyFromArche('wraith', e.x + ox, e.z + oz, 0.9);
          m.aggro = true;
          this.enemies.push(m);
        }
      }

      this.syncEnemyVisual(e);
    }
  }

  private syncEnemyVisual(e: EnemyRt) {
    if (e.sprite) {
      e.sprite.root.position.set(e.x, e.y, e.z);
      // Map enemy state to shared visual states
      const vs = makeVisual({
        state: e.state === 'chase' ? 'idle' : (e.state === 'idle' ? 'idle' : e.state),
        moving: e.moving,
        facing: e.facing,
        walkDist: e.walkDist,
        stateElapsed: e.stateTime,
        deadElapsed: e.state === 'dead' ? e.stateTime : 0,
        tintFlash: e.tintFlash,
        windupDuration: e.stateDur,
        attackElapsed: e.stateTime,
      });
      e.sprite.update(vs, this.camera.position, this.camYaw);
    }
    if (e.hound) {
      e.hound.root.position.set(e.x, e.y, e.z);
      e.hound.root.rotation.y = e.facing;
      if (e.state === 'dead') {
        e.hound.root.rotation.z = Math.min(Math.PI * 0.48, e.stateTime * 3.5);
        e.hound.root.position.y = e.y + 0.1;
      } else {
        e.hound.root.rotation.z = 0;
        e.hound.root.position.y = e.y;
        const ph = e.walkDist * 3.2;
        e.hound.legs.forEach((l, idx) => {
          const phaseOff = idx === 0 || idx === 3 ? 0 : Math.PI;
          l.rotation.x = e.moving ? Math.sin(ph + phaseOff) * 0.7 : 0;
        });
        if (e.state === 'windup') {
          e.hound.bodyGroup.rotation.x = -0.18; // rear back to pounce
          e.hound.head.rotation.x = -0.2;
        } else if (e.state === 'attack') {
          e.hound.bodyGroup.rotation.x = 0.25;
          e.hound.head.rotation.x = 0.35;
        } else {
          e.hound.bodyGroup.rotation.x = Math.sin(ph * 2) * 0.04 * (e.moving ? 1 : 0);
          e.hound.head.rotation.x = e.bound > 0 ? 0.25 : 0;
        }
      }
      // Hit tint on wolf materials
      for (const m of e.hound.mats) {
        if (e.tintFlash > 0) m.emissive.setRGB(e.tintFlash * 0.6, e.tintFlash * 0.1, e.tintFlash * 0.08);
        else m.emissive.setRGB(0, 0, 0);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Projectiles & Boss Rings
  // -------------------------------------------------------------------------
  private spawnProjectile(kind: ProjectileRt['kind'], x: number, y: number, z: number, vx: number, vy: number, vz: number, friendly: boolean, dmg: number, color: number, aoe: number, life = 2) {
    const geo = kind === 'windwave' ? new THREE.OctahedronGeometry(0.75, 0) : new THREE.OctahedronGeometry(kind === 'soul' ? 0.6 : 0.5, 0);
    const mat = new THREE.MeshBasicMaterial({ color });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    if (kind === 'sunlance') mesh.scale.set(0.6, 0.6, 3.2);
    else if (kind === 'windwave') mesh.scale.set(2.2, 0.7, 0.3);
    this.projGroup.add(mesh);
    this.projectiles.push({ x, y, z, vx, vy, vz, life, dmg, color, friendly, kind, aoe, mesh, trailTimer: 0 });
  }

  private spawnRing(x: number, y: number, z: number, maxR: number, life: number, dmg: number) {
    const geo = new THREE.RingGeometry(0.86, 1.0, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0x9ef0c8, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y + 0.3, z);
    this.projGroup.add(mesh);
    this.rings.push({ x, y, z, r: 1, maxR, life, maxLife: life, dmg, hitPlayer: false, mesh });
  }

  private updateProjectiles(dt: number) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.trailTimer -= dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.rotation.y += dt * 12;
      if (p.trailTimer <= 0) {
        p.trailTimer = 0.05;
        this.fx.spawnBurst(p.x, p.y, p.z, 1, p.color, 1.5, 0.5);
      }

      let hit = false;
      if (p.friendly) {
        for (const e of this.enemies) {
          if (e.hp <= 0 || (e.isBoss && !this.bossActive)) continue;
          const r = e.isBoss ? 3.0 : 1.5;
          if (Math.hypot(e.x - p.x, e.z - p.z) < r + p.aoe * 0.45 && Math.abs((e.y + 1.5) - p.y) < 3.5) {
            hit = true;
            if (p.kind === 'fireball') {
              // AoE burst
              this.fx.spawnBurst(p.x, p.y, p.z, 50, 0xff7a2a, 11, 10);
              audio.play('crit');
              for (const t of this.enemies) {
                if (t.hp <= 0 || (t.isBoss && !this.bossActive)) continue;
                if (Math.hypot(t.x - p.x, t.z - p.z) < p.aoe) {
                  this.damageEnemy(t, Math.round(p.dmg));
                }
              }
            } else {
              const mult = p.kind === 'sunlance' && e.arche.undead ? 2 : 1;
              this.damageEnemy(e, Math.round(p.dmg * mult));
            }
            break;
          }
        }
      } else {
        // Hostile boss soul orb vs player
        if (this.pState !== 'dead' && Math.hypot(this.px - p.x, this.pz - p.z) < 1.6 && Math.abs(this.py + 1.6 - p.y) < 2.6) {
          this.damagePlayer(p.dmg, p.x, p.z);
          hit = true;
        }
      }

      // Wall / expiry check
      const wallBlocked = this.zone.canStand ? !this.zone.canStand(p.x, p.z) : false;
      if (hit || p.life <= 0 || wallBlocked) {
        if (p.kind === 'fireball' && !hit && wallBlocked) {
          this.fx.spawnBurst(p.x, p.y, p.z, 30, 0xff6a2a, 8, 8);
          for (const t of this.enemies) {
            if (t.hp > 0 && Math.hypot(t.x - p.x, t.z - p.z) < p.aoe) this.damageEnemy(t, Math.round(p.dmg * 0.8));
          }
        }
        this.projGroup.remove(p.mesh);
        p.mesh.geometry.dispose();
        (p.mesh.material as THREE.Material).dispose();
        this.projectiles.splice(i, 1);
      }
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      r.r = r.maxR * (1 - Math.max(0, r.life) / r.maxLife);
      r.mesh.scale.set(r.r, 1, r.r);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, r.life / r.maxLife);
      if (!r.hitPlayer && Math.abs(Math.hypot(this.px - r.x, this.pz - r.z) - r.r) < 1.8) {
        r.hitPlayer = true;
        this.damagePlayer(r.dmg, r.x, r.z);
      }
      if (r.life <= 0) {
        this.projGroup.remove(r.mesh);
        r.mesh.geometry.dispose();
        (r.mesh.material as THREE.Material).dispose();
        this.rings.splice(i, 1);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Main Frame Loop
  // -------------------------------------------------------------------------
  private loop = (now: number) => {
    if (this.disposed) return;
    const frameStart = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastNow) / 1000));
    this.lastNow = now;
    this.clockTime += dt;

    // FPS & scanline stats
    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    this.input.beginFrame();
    this.update(dt);
    this.ps1.renderScene(this.scene);

    // Clear and draw 320x240 2D HUD
    renderHud(this.hudCtx, this.buildHudModel(), this.assets.images);
    this.input.endFrame();

    this.cpuMs = this.cpuMs * 0.85 + (performance.now() - frameStart) * 0.15;
    this.rafId = requestAnimationFrame(this.loop);
  };

  private update(dt: number) {
    // Global hotkeys
    if (this.input.pressed.has('prof')) {
      this.profilerVisible = !this.profilerVisible;
    }

    // Fade transitions
    if (this.fadeMode === 'out') {
      this.fadeAlpha = Math.min(1, this.fadeAlpha + dt * 2.8);
      if (this.fadeAlpha >= 0.99 && this.pendingZoneSwitch) {
        const fn = this.pendingZoneSwitch;
        this.pendingZoneSwitch = null;
        fn();
        this.fadeMode = 'in';
      }
    } else if (this.fadeMode === 'in') {
      this.fadeAlpha = Math.max(0, this.fadeAlpha - dt * 1.8);
      if (this.fadeAlpha <= 0) this.fadeMode = 'none';
    }

    this.bannerTimer = Math.max(0, this.bannerTimer - dt);
    this.toastTimer = Math.max(0, this.toastTimer - dt);
    if (this.vanquishedTimer > 0) this.vanquishedTimer = Math.max(0, this.vanquishedTimer - dt);
    if (this.itemPopup && this.mode !== 'dialogue') {
      this.itemPopup.timer -= dt;
      if (this.itemPopup.timer <= 0) this.itemPopup = undefined;
    }
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 3);
    this.healFlash = Math.max(0, this.healFlash - dt * 2);
    if (this.hurtTrailTimer > 0) {
      this.hurtTrailTimer -= dt;
      if (this.hurtTrailTimer <= 0) this.hurtHp = undefined;
    }

    if (this.mode === 'boot') {
      this.bootTime += dt;
      this.updateCamera(0.016, true);
      this.fx.update(dt, this.camera.position, { x: this.px, y: this.py, z: this.pz });
      const anyPress = this.input.pressed.size > 0;
      if (this.bootTime > 2.7 || (this.bootTime > 0.4 && anyPress)) {
        this.goTitle();
      }
      return;
    }

    if (this.mode === 'title') {
      this.titleIndex = this.updateVerticalMenu(this.titleIndex, 3);
      this.updateCamera(dt, true);
      this.fx.update(dt, this.camera.position);
      this.zone.extraUpdate?.(dt, this.clockTime, this.camera.position);
      if (this.input.pressed.has('cross') || this.input.pressed.has('start')) {
        audio.init();
        if (this.titleIndex === 0) {
          this.mode = 'class_select';
          this.classIndex = 0;
          audio.play('confirm');
        } else if (this.titleIndex === 1) {
          if (this.hasSave) this.loadSavedGame();
          else audio.play('back');
        } else {
          this.controlsReturn = 'title';
          this.controlsScroll = 0;
          this.mode = 'controls';
          audio.play('confirm');
        }
      }
      return;
    }

    if (this.mode === 'class_select') {
      this.updateCamera(dt, true);
      this.fx.update(dt, this.camera.position);
      if (this.input.pressed.has('left')) { this.classIndex = (this.classIndex + 2) % 3; audio.play('cursor'); }
      if (this.input.pressed.has('right')) { this.classIndex = (this.classIndex + 1) % 3; audio.play('cursor'); }
      if (this.input.pressed.has('cross')) { audio.play('confirm'); this.startNewGame(this.classIndex); }
      if (this.input.pressed.has('circle') || this.input.pressed.has('start')) { this.mode = 'title'; audio.play('back'); }
      return;
    }

    if (this.mode === 'controls') {
      this.controlsScroll += dt;
      if (this.input.pressed.has('start') || this.input.pressed.has('circle') || this.input.pressed.has('cross')) {
        audio.play('back');
        if (this.controlsReturn === 'pause') {
          this.mode = 'pause';
        } else {
          this.mode = 'title';
        }
      }
      return;
    }

    if (this.mode === 'pause') {
      this.updatePauseMenu();
      this.fx.update(dt * 0.2, this.camera.position);
      return;
    }

    if (this.mode === 'map') {
      this.updateMapInput();
      this.fx.update(dt * 0.2, this.camera.position);
      return;
    }

    if (this.mode === 'dialogue') {
      this.updateDialogue(dt);
      this.updateCamera(dt * 0.4, false);
      this.fx.update(dt, this.camera.position, { x: this.px, y: this.py, z: this.pz });
      this.zone.extraUpdate?.(dt, this.clockTime, this.camera.position);
      this.updateNpcVisuals(dt);
      return;
    }

    if (this.mode === 'dead') {
      this.deadTimer += dt;
      this.fx.update(dt, this.camera.position);
      if (this.deadTimer > 1.1 && (this.input.pressed.has('cross') || this.input.pressed.has('start') || this.deadTimer > 8)) {
        // Respawn at last checkpoint Far Lantern
        this.loadZoneImmediate(this.checkpoint.zoneId, { x: this.checkpoint.x, z: this.checkpoint.z, facing: this.checkpoint.facing });
        this.recalcStats(false);
        this.hp = this.maxHp; this.mp = this.maxMp; this.st = this.maxSt;
        this.flasks = this.maxFlasks;
        this.pState = 'idle';
        this.pTime = 0;
        this.bossSlain = !!this.flags.bossSlain;
        this.mode = 'playing';
        this.fadeAlpha = 1;
        this.fadeMode = 'in';
        this.healFlash = 1;
        this.showBanner('THE FAR LANTERN', 'YOU RISE AGAIN BY ITS FLAME', 2.8);
      }
      return;
    }

    if (this.mode === 'ending') {
      this.endingIndex = this.updateVerticalMenu(this.endingIndex, 2);
      if (this.input.pressed.has('cross')) {
        audio.play('confirm');
        if (this.endingIndex === 0) {
          this.mode = 'playing';
          this.toast('The realm remains yours to explore. All 15 towns & 7 ruins are open.', 5);
        } else {
          this.onOpenSource?.();
        }
      }
      return;
    }

    // mode === 'playing'
    if (this.input.pressed.has('start')) {
      this.startPauseMenu();
      return;
    }
    if (this.input.pressed.has('map')) {
      this.openMap();
      return;
    }

    this.updateZonePrompt();

    // Hitstop freeze (game.c ALD_HITSTOP_FRAMES) -- freeze actors, keep FX/input snappy
    if (this.hitstop > 0) {
      this.hitstop -= dt;
      this.fx.update(dt * 0.3, this.camera.position);
      this.updateCamera(dt);
      this.updateHudCameraShake(dt);
      this.heroSprite.update(this.makeHeroVisual(), this.camera.position, this.camYaw);
      return;
    }

    // Cross interact
    if (this.input.pressed.has('cross') && this.currentPrompt) {
      this.interactWithTarget();
      if (this.mode !== 'playing') return;
    }

    if (this.itemPopup && this.input.pressed.has('cross')) {
      this.itemPopup = undefined;
    }

    this.updatePlayer(dt);
    if (this.pState === 'dead') {
      this.deadTimer = 0;
      this.mode = 'dead';
      this.fadeAlpha = 0;
    }
    this.updateEnemies(dt);
    this.updateProjectiles(dt);
    this.updateCamera(dt);
    this.updateNpcVisuals(dt);
    this.fx.update(dt, this.camera.position, { x: this.px, y: this.py, z: this.pz });
    this.zone.extraUpdate?.(dt, this.clockTime, this.camera.position);

    // Dynamic biome fog on overworld
    if (this.zone.kind === 'overworld') {
      const reg = overworldRegionAt(this.px, this.pz);
      this.zone.region = reg;
      this.zone.name = `The Overworld · ${reg}`;
      const f = OW_REGION_FOG[reg] || OW_REGION_FOG.Crownlands;
      this.ps1.setFog(f.hex, f.near, f.far);
    } else {
      this.ps1.setFog(this.zone.fogHex, this.zone.fogNear, this.zone.fogFar);
    }

    // Animate chest lids & floating relics
    for (const it of this.zone.interactables) {
      if (it.type === 'chest' && it.opened && it.mesh && it.mesh.rotation.x > -1.75) {
        it.mesh.rotation.x = Math.max(-1.75, it.mesh.rotation.x - dt * 8);
      }
    }

    // Floaters update
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      f.life -= dt;
      f.y += f.vy * dt;
      f.vy *= 0.95;
      if (f.life <= 0) this.floaters.splice(i, 1);
    }

    // Update HUD projection overlays
    this.computeWorldOverlays();

    // Hero sprite update
    this.heroSprite.root.position.set(this.px, this.py, this.pz);
    this.heroSprite.update(this.makeHeroVisual(), this.camera.position, this.camYaw);
  }

  private updateHudCameraShake(dt: number) {
    this.camShake = Math.max(0, this.camShake - dt * 2.5);
  }

  private makeHeroVisual() {
    return makeVisual({
      state: this.pState,
      moving: this.moving,
      facing: this.facing,
      walkDist: this.walkDist,
      attackElapsed: this.pTime,
      attackCombo: this.comboIndex,
      rollElapsed: this.pTime,
      stateElapsed: this.pTime,
      deadElapsed: this.deadTimer,
      tintFlash: this.pState === 'hurt' ? 0.8 : 0,
    });
  }

  private updateVerticalMenu(cur: number, len: number): number {
    let next = cur;
    if (this.input.pressed.has('up')) { next = (cur - 1 + len) % len; audio.play('cursor'); }
    if (this.input.pressed.has('down')) { next = (cur + 1) % len; audio.play('cursor'); }
    return next;
  }

  private goTitle() {
    this.mode = 'title';
    this.bootTime = 0;
    this.bossActive = false;
    audio.init();
    audio.play('boot');
    audio.setAmbientMode('menu');
    if (this.zone.id !== 'town:alderhelm') {
      this.loadZoneImmediate('town:alderhelm', { x: -4, z: 34, facing: Math.PI });
    }
    this.px = -4; this.pz = 34; this.facing = Math.PI;
    this.heroSprite.root.visible = true;
  }

  private updateZonePrompt() {
    this.currentPrompt = undefined;
    let bestD = Infinity;
    for (const it of this.zone.interactables) {
      if (it.type === 'mournstone' && !this.bossSlain) continue;
      if (it.type === 'fog_gate' && (this.bossActive || this.bossSlain || !this.boss)) continue;
      const d = Math.hypot(this.px - it.x, this.pz - it.z);
      if (d <= it.radius && d < bestD) {
        bestD = d;
        this.currentPrompt = it;
      }
    }
  }

  private updateNpcVisuals(dt: number) {
    for (const n of this.zone.npcs) {
      const d = Math.hypot(n.x - this.px, n.z - this.pz);
      const face = (this.mode === 'dialogue' && this.dlg?.npc === n) || d < 7
        ? Math.atan2(this.px - n.x, this.pz - n.z)
        : n.facing;
      const nf = turnToward(n.sprite.lastFacing || n.facing, face, dt * 5);
      n.sprite.lastFacing = nf;
      const vs = makeVisual({ state: 'idle', moving: false, facing: nf, walkDist: 0 });
      n.sprite.root.position.set(n.x, n.y, n.z);
      n.sprite.update(vs, this.camera.position, this.camYaw);
    }
  }

  private updateCamera(dt: number, titleMode = false) {
    if (titleMode) {
      // Slow atmospheric orbit around Alderhelm's Far Lantern plaza showing cottages & Hall
      const ang = this.clockTime * 0.12 + 0.5;
      const tx = -10, tz = 10;
      this.camera.position.set(tx + Math.sin(ang) * 34, 13 + Math.sin(ang * 0.6) * 2, tz + Math.cos(ang) * 34);
      this.camera.lookAt(tx, 4.5, tz);
      return;
    }

    // Follow player smoothly with boom
    const targetPos = new THREE.Vector3(this.px, this.py + 2.1, this.pz);
    const dist = this.zone.kind === 'dungeon' ? 10.2 : 12.5;
    const height = this.zone.kind === 'dungeon' ? 5.6 : 6.6;
    const bx = targetPos.x - Math.sin(this.camYaw) * dist;
    const bz = targetPos.z - Math.cos(this.camYaw) * dist;
    const by = Math.max(this.zone.heightAt(bx, bz) + 1.6, this.py + height);

    this.camShake = Math.max(0, this.camShake - dt * 2.5);
    const shakeX = (Math.random() - 0.5) * this.camShake * 1.6;
    const shakeY = (Math.random() - 0.5) * this.camShake * 1.2;

    const desired = new THREE.Vector3(bx, by, bz);
    // Immediate follow on load (dt >= 1) else smooth lerp
    const k = dt >= 1 ? 1 : Math.min(1, dt * 12);
    this.camPosCur.lerp(desired, k);
    this.camera.position.set(this.camPosCur.x + shakeX, this.camPosCur.y + shakeY, this.camPosCur.z);

    // Lock-on slight framing toward midpoint
    let lx = targetPos.x, lz = targetPos.z;
    if (this.lockTarget) {
      lx = (this.px * 2 + this.lockTarget.x) / 3;
      lz = (this.pz * 2 + this.lockTarget.z) / 3;
    }
    this.camera.lookAt(lx, this.py + 1.8, lz);
  }

  private computeWorldOverlays() {
    this.hudOverlays = [];
    const v = new THREE.Vector3();
    for (const e of this.enemies) {
      if (e.hp <= 0) continue;
      if (!e.isBoss) {
        const d = Math.hypot(e.x - this.px, e.z - this.pz);
        if (d < 42) {
          v.set(e.x, e.y + e.arche.height * (e.arche.kind === 'hound' ? 1.6 : 1.25) + 0.6, e.z).project(this.camera);
          if (v.z < 1 && v.z > -1) {
            const sx = (v.x * 0.5 + 0.5) * 320, sy = (-v.y * 0.5 + 0.5) * 240;
            if (e.state === 'windup') {
              this.hudOverlays.push({ x: sx, y: sy - 8, kind: 'warn' });
            }
            if (e.hp < e.maxHp || d < 18) {
              this.hudOverlays.push({ x: sx, y: sy, kind: 'enemyHp', ratio: e.hp / e.maxHp });
            }
          }
        }
      }
      if (this.lockTarget === e) {
        v.set(e.x, e.y + (e.isBoss ? 3.4 : 1.8), e.z).project(this.camera);
        if (v.z < 1) {
          this.hudOverlays.push({ x: (v.x * 0.5 + 0.5) * 320, y: (-v.y * 0.5 + 0.5) * 240, kind: 'lock' });
        }
      }
    }

    // NPC labels when close & not in combat
    if (this.pState === 'idle') {
      for (const n of this.zone.npcs) {
        const d = Math.hypot(n.x - this.px, n.z - this.pz);
        if (d < 16) {
          v.set(n.x, n.y + 3.3, n.z).project(this.camera);
          if (v.z < 1) {
            this.hudOverlays.push({ x: (v.x * 0.5 + 0.5) * 320, y: (-v.y * 0.5 + 0.5) * 240, kind: 'name', text: n.role.toUpperCase() });
          }
        }
      }
    }

    for (const f of this.floaters) {
      v.set(f.x, f.y, f.z).project(this.camera);
      if (v.z < 1) {
        this.hudOverlays.push({ x: (v.x * 0.5 + 0.5) * 320, y: (-v.y * 0.5 + 0.5) * 240, kind: 'dmg', text: f.text, color: f.color });
      }
    }
  }

  private questDescription(): string {
    if (this.bossSlain && !this.flags.endingCrown && !this.flags.endingStone) return 'Approach the far south dais in Velmora and claim the Iron Crown.';
    if (this.flags.endingCrown) return 'The Iron Crown of Alderich is reclaimed. The Free Houses hold to their oath.';
    if (this.flags.endingStone) return 'You touched the Mournstone. What remains is Unresolved.';
    if (this.ownedWeapons.includes('sunblade')) return 'Enter Velmora (southern Mournlands, map M) and cast down The Crowned Lich.';
    if (this.visitedTowns.includes('hearthcross')) return 'Seek Sunblade in the Barrow Road barrows (Barrowgate ruin) or explore Alderich\'s 7 ruins.';
    if (this.zone.id === 'overworld') return 'Follow the cobbled King\'s Road south from Alderhelm to Hearthcross.';
    return 'Explore Alderhelm, speak with its folk (E), then leave by the South Gate onto the King\'s Road.';
  }

  private questTargetWorld(): { x: number; z: number } | null {
    // Return compass direction point on current overworld or exit target
    if (this.zone.kind === 'overworld') {
      if (!this.visitedTowns.includes('hearthcross')) {
        const m = ALL_MARKERS.find((mk) => mk.id === 'hearthcross');
        if (m) return { x: m.worldX, z: m.worldZ };
      }
      if (!this.ownedWeapons.includes('sunblade')) {
        const m = ALL_MARKERS.find((mk) => mk.id === 'barrowgate-last-gate');
        if (m) return { x: m.worldX, z: m.worldZ };
      }
      if (!this.bossSlain) {
        const m = ALL_MARKERS.find((mk) => mk.id === 'velmora-mournstone-vault');
        if (m) return { x: m.worldX, z: m.worldZ };
      }
      return null;
    }
    if (this.zone.kind === 'town') {
      const ex = this.zone.interactables.find((it) => it.type === 'exit');
      if (ex) return { x: ex.x, z: ex.z };
    }
    return null;
  }

  private buildHudModel(): HudModel {
    const atlas = worldToAtlas(this.px, this.pz);
    let dlgHud: HudModel['dialogue'] = null;
    if (this.mode === 'dialogue' && this.dlg) {
      const node = this.dlg.graph.nodes[this.dlg.nodeId];
      if (node) {
        let lines: string[] = [];
        if (!this.dlg.showChoices) {
          const p = node.pages[this.dlg.pageIndex] || '';
          lines = wrapText(p.slice(0, Math.floor(this.dlg.charsShown)), 37).slice(0, 5);
        }
        dlgHud = {
          speaker: node.speaker,
          title: node.title,
          texKey: node.texKey,
          lines,
          showChoices: this.dlg.showChoices,
          choiceLabels: (node.choices || []).slice(0, 5).map((c) => c.label),
          selectedChoice: this.dlg.selectedChoice,
          promptText: node.next || (node.choices && node.choices.length) || this.dlg.pageIndex < node.pages.length - 1 ? '✕ MORE' : '✕ CLOSE',
        };
      }
    }

    const promptLabel = this.currentPrompt && this.mode === 'playing'
      ? (this.currentPrompt.type === 'mournstone' ? 'CLAIM THE IRON CROWN' : this.currentPrompt.label)
      : '';
    const promptSkulls = this.currentPrompt?.marker?.threat || 0;

    const b = this.boss;
    const bossActive = this.bossActive && b && b.hp > 0;

    return {
      mode: this.mode,
      bootTime: this.bootTime,
      titleIndex: this.titleIndex,
      hasSave: this.hasSave,
      classIndex: this.classIndex,
      time: this.clockTime,
      hp: this.hp, maxHp: this.maxHp,
      st: this.st, maxSt: this.maxSt,
      mp: this.mp, maxMp: this.maxMp,
      flasks: this.flasks, maxFlasks: this.maxFlasks,
      crowns: this.crowns,
      equippedWeaponName: WEAPONS[this.weaponId]?.name || this.weaponId,
      zoneName: this.zone?.name || '',
      zoneSubtitle: this.zone?.subtitle || '',
      regionName: this.zone?.region || 'Crownlands',
      bannerTimer: this.bannerTimer,
      bannerMax: this.bannerMax,
      bannerTitle: this.bannerTitle,
      bannerSub: this.bannerSub,
      promptLabel,
      promptSkulls,
      bossActive: !!bossActive,
      bossName: b ? 'The Crowned Lich' : 'Boss',
      bossHp: b ? b.hp : 0,
      bossMaxHp: b ? b.maxHp : 1,
      bossPhase: b && b.hp <= b.maxHp * 0.5 ? 2 : 1,
      vanquishedTimer: this.vanquishedTimer,
      overlays: this.hudOverlays,
      itemPopup: this.itemPopup,
      fadeAlpha: this.fadeAlpha,
      healFlash: this.healFlash,
      hurtFlash: this.hurtFlash,
      hurtCooldown: 0,
      hurtHp: this.hurtHp,
      dialogue: dlgHud,
      menu: this.mode === 'pause' && this.menu ? this.buildPauseMenu() : null,
      mapMarkers: ALL_MARKERS,
      mapIndex: this.mapIndex,
      heading: this.camYaw,
      objectiveBearing: (() => {
        const qt = this.questTargetWorld();
        return qt ? Math.atan2(qt.x - this.px, qt.z - this.pz) : undefined;
      })(),
      playerAtlasX: this.zone?.kind === 'overworld' ? atlas.x : 50,
      playerAtlasZ: this.zone?.kind === 'overworld' ? atlas.z : 50,
      playerFacing: this.facing,
      endingTitle: this.endingTitle,
      endingLines: this.endingLines,
      endingStats: [
        `Artifacts claimed: ${this.ownedArtifacts.length} / 17`,
        `Towns visited: ${this.visitedTowns.length} / 15`,
        this.bossSlain ? 'The Crowned Lich: defeated' : 'Velmora stands',
      ],
      endingIndex: this.endingIndex,
      profilerVisible: this.profilerVisible,
      cpuScanlines: clamp(Math.round((this.cpuMs / 16.67) * 190) + 28, 38, 245),
      fps: this.fps,
      triCount: 0,
      toastText: this.toastText,
      toastTimer: this.toastTimer,
    };
  }

  private showBanner(title: string, sub: string, seconds = 3) {
    this.bannerTitle = title;
    this.bannerSub = sub;
    this.bannerTimer = seconds;
    this.bannerMax = seconds;
  }

  private toast(text: string, secs = 3) {
    this.toastText = text.toUpperCase();
    this.toastTimer = secs;
  }

  // Expose imperative helpers for React components
  openMenuExternal() {
    if (this.mode === 'playing') this.startPauseMenu();
    else if (this.mode === 'pause') { this.menu = undefined; this.mode = 'playing'; }
  }
  openMapExternal() {
    if (this.mode === 'playing') this.openMap();
    else if (this.mode === 'map') this.mode = 'playing';
  }
  skipToTitle() {
    this.loadZoneImmediate('town:alderhelm', { x: -4, z: 34, facing: Math.PI });
    this.goTitle();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.input.detach();
    this.clearEnemies();
    this.clearProjectilesAndRings();
    this.fx.dispose();
    for (const z of this.zoneCache.values()) {
      z.root.removeFromParent();
      disposeGroup(z.root);
    }
    this.zoneCache.clear();
    this.zone?.root.removeFromParent();
    this.heroSprite.dispose();
    this.ps1.dispose();
    audio.dispose();
  }
}

