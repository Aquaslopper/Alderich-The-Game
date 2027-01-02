import { OverworldMarker } from '../data/lore';

export type Mode =
  | 'boot' | 'title' | 'class_select' | 'controls'
  | 'playing' | 'dialogue' | 'pause' | 'map' | 'dead' | 'ending';

export interface MenuRow {
  label: string;
  right?: string;
  selected?: boolean;
  disabled?: boolean;
  value?: string;
}

export interface HudMenuState {
  title: string;
  subtitle?: string;
  rows: MenuRow[];
  index: number;
  footer: string;
  detailTitle?: string;
  detailLines?: string[];
  statsBlock?: string[];
}

export interface DialogueHudState {
  speaker: string;
  title: string;
  texKey: string;
  lines: string[];
  showChoices: boolean;
  choiceLabels: string[];
  selectedChoice: number;
  promptText: string;
}

export interface HudOverlayItem {
  x: number; y: number;      // pixel coords on 320x240
  kind: 'lock' | 'enemyHp' | 'dmg' | 'warn' | 'name' | 'mark';
  text?: string;
  ratio?: number;
  color?: string;
}

export interface ItemPopup {
  name: string;
  tier: string;
  type: string;
  power: string;
  curse?: string | null;
  timer: number;
  customNote?: string;
}

export interface HudModel {
  mode: Mode;
  bootTime: number;
  titleIndex: number;
  hasSave: boolean;
  classIndex: number;
  time: number;

  // Player vitals
  hp: number; maxHp: number;
  st: number; maxSt: number;
  mp: number; maxMp: number;
  flasks: number; maxFlasks: number;
  crowns: number;
  equippedWeaponName: string;

  zoneName: string;
  zoneSubtitle: string;
  regionName: string;
  bannerTimer: number;
  bannerMax: number;
  bannerTitle: string;
  bannerSub: string;

  promptLabel: string;
  promptSkulls: number;

  bossActive: boolean;
  bossName: string;
  bossHp: number;
  bossMaxHp: number;
  bossPhase: number;
  vanquishedTimer: number;

  overlays: HudOverlayItem[];
  itemPopup?: ItemPopup;
  fadeAlpha: number;
  healFlash: number;
  hurtFlash: number;
  hurtCooldown: number;
  hurtHp?: number; // delayed yellow damage trail on HP bar

  dialogue: DialogueHudState | null;
  menu: HudMenuState | null;

  // Map overlay
  mapMarkers: OverworldMarker[];
  mapIndex: number;
  heading: number;
  objectiveBearing?: number;
  playerAtlasX: number;
  playerAtlasZ: number;
  playerFacing: number;
  mapInTown?: string;

  // Ending
  endingTitle: string;
  endingLines: string[];
  endingStats: string[];
  endingIndex: number;

  // Status / profiler
  profilerVisible: boolean;
  cpuScanlines: number;
  fps: number;
  triCount: number;
  toastText: string;
  toastTimer: number;
}
