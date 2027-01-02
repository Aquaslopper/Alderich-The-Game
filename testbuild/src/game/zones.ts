import * as THREE from 'three';
import { CollisionWorld } from './collision';
import { Town, Ruin, OverworldMarker } from '../data/lore';
import { Billboarding } from './sprites';

export type NpcRole = 'warden' | 'lampkeeper' | 'merchant' | 'smith' | 'priest' | 'innkeeper';

export interface NpcInstance {
  index: number;
  role: NpcRole;
  npcKey?: string;           // special canonical character id ('maren', 'cassa', 'vell', 'borin', 'kerrin', ...)
  name: string;
  title: string;
  texKey: string;
  townId: string; // town data id for canonical services/lore
  x: number;
  z: number;
  y: number;
  facing: number;
  sprite: Billboarding;
  swayPhase: number;
}

export interface Interactable {
  id: string;
  type: 'enter' | 'exit' | 'lantern' | 'npc' | 'chest' | 'lore' | 'fog_gate' | 'lever' | 'mournstone' | 'shrine';
  x: number;
  y: number;
  z: number;
  radius: number;
  label: string;
  targetZone?: string;
  spawnHint?: { x: number; z: number }; // where to appear in target zone
  returnZone?: string;                  // stored for exit portals
  npcIndex?: number;
  itemId?: string;                      // artifact id inside chest
  weaponId?: string;                    // weapon id if weapon chest
  coins?: number;                       // crowns found in chest
  loreTitle?: string;
  loreLines?: string[];
  opened?: boolean;
  mesh?: THREE.Object3D;                // chest lid group or lever pivot for animation
  marker?: OverworldMarker;             // linked overworld marker
}

export interface EnemySpawnDef {
  archetype: string;
  x: number;
  z: number;
  levelScale?: number; // multiplier on HP & damage (from ruin threat)
}

export interface BuiltZone {
  id: string;
  kind: 'overworld' | 'town' | 'dungeon';
  name: string;
  subtitle: string;
  region: string;
  root: THREE.Group;
  collision: CollisionWorld;
  interactables: Interactable[];
  npcs: NpcInstance[];
  spawns: EnemySpawnDef[];
  heightAt: (x: number, z: number) => number;
  fogHex: number;
  fogNear: number;
  fogFar: number;
  ambientColor: number;
  ambientIntensity: number;
  sunColor: number;
  sunIntensity: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  spawnPoint: { x: number; z: number; facing: number };
  fogGatePos?: { x: number; z: number };
  bossSpawn?: { x: number; z: number };
  bossArenaRadius?: number;
  hasBoss?: boolean;
  mournstonePos?: { x: number; z: number };
  waterLevel?: number;
  mapMarkers?: Array<{ x: number; z: number; label: string; kind: 'npc' | 'lantern' | 'exit' | 'boss' | 'chest' }>;
  town?: Town;
  ruin?: Ruin;
  dungeonTheme?: string;
  canStand?: (x: number, z: number) => boolean;
  flameSpots?: Array<{ x: number; y: number; z: number; size: number; tintHex?: number }>;
  billboards?: THREE.Object3D[];
  extraUpdate?: (dt: number, time: number, camPos: THREE.Vector3) => void;
}

export function disposeGroup(root: THREE.Group) {
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
      else mat.dispose();
    } else {
      const p = obj as THREE.Points;
      if (p.isPoints) {
        p.geometry.dispose();
        (p.material as THREE.Material).dispose();
      }
    }
  });
}
