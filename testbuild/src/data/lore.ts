// Canonical Alderich world data, imported verbatim from the upstream snapshot
// committed in Aquaslopper/Alderich-The-Game (data/upstream/*.json).
// Nothing below is invented geography: atlas.x / atlas.y come from towns.json.

import townsRaw from '../../original-psx/data/upstream/towns.json?raw';
import ruinsRaw from '../../original-psx/data/upstream/ruins.json?raw';
import monstersRaw from '../../original-psx/data/upstream/monsters.json?raw';
import artifactsRaw from '../../original-psx/data/upstream/artifacts.json?raw';
import heroesRaw from '../../original-psx/data/upstream/heroes.json?raw';
import spellsRaw from '../../original-psx/data/upstream/spells.json?raw';
import factionsRaw from '../../original-psx/data/upstream/factions.json?raw';
import pressRaw from '../../original-psx/data/upstream/press.json?raw';

export interface Town {
  id: string;
  name: string;
  region: string;
  type: string;
  population: number;
  notable: string[];
  atlas: { x: number; y: number };
  description: string;
  services: { inn: string; market: string; faith: string; defence: string };
}

export interface Ruin {
  id: string;
  name: string;
  region: string;
  threat: number;
  threatLabel: string;
  defence: string;
  access: string;
  price: string;
  description: string;
}

export interface MonsterLore {
  id: string;
  name: string;
  category: string;
  hd: number;
  ac: number;
  speed: number;
  resistances: string[];
  loot: string[];
  description: string;
}

export interface Artifact {
  id: string;
  name: string;
  tier: string;
  type: string;
  power: string;
  curse: string | null;
  description: string;
}

export interface HeroClass {
  id: string;
  class: string;
  sphere: string;
  oath: string;
  startingSpells: string[];
  description: string;
}

export interface SpellLore {
  id: string;
  name: string;
  sphere: string;
  tier: number;
  mana: number;
  description: string;
  effect: string;
}

export interface FactionLore {
  id: string;
  name: string;
  type: string;
  alignment: string;
  sigil: string;
  leader: string;
  description: string;
}

export interface PressEntry {
  id: string;
  name: string;
  type: string;
  keeper: string;
  status: string;
  description: string;
  charge: string;
}

export const TOWNS: Town[] = JSON.parse(townsRaw).towns;
export const RUINS: Ruin[] = JSON.parse(ruinsRaw).ruins;
export const MONSTERS: MonsterLore[] = JSON.parse(monstersRaw).monsters;
export const ARTIFACTS: Artifact[] = JSON.parse(artifactsRaw).artifacts;
export const HERO_CLASSES: HeroClass[] = JSON.parse(heroesRaw).classes;
export const SPELLS: SpellLore[] = JSON.parse(spellsRaw).spells;
export const FACTIONS: FactionLore[] = JSON.parse(factionsRaw).factions;
export const PRESS: PressEntry[] = JSON.parse(pressRaw).entries;

export const TOWN_BY_ID: Record<string, Town> = Object.fromEntries(TOWNS.map((t) => [t.id, t]));
export const RUIN_BY_ID: Record<string, Ruin> = Object.fromEntries(RUINS.map((r) => [r.id, r]));
export const MONSTER_BY_ID: Record<string, MonsterLore> = Object.fromEntries(MONSTERS.map((m) => [m.id, m]));
export const ARTIFACT_BY_ID: Record<string, Artifact> = Object.fromEntries(ARTIFACTS.map((a) => [a.id, a]));
export const SPELL_BY_ID: Record<string, SpellLore> = Object.fromEntries(SPELLS.map((s) => [s.id, s]));

/** World coordinate mapping from overworld.h / overworld.c adapted to Three.js units.
 *  Atlas % (0..100) -> (atlas - 50) * 12. Canonically Alderhelm sits at (47, 46). */
export const ATLAS_SCALE = 12;
export function atlasToWorld(ax: number, az: number): { x: number; z: number } {
  return { x: (ax - 50) * ATLAS_SCALE, z: (az - 50) * ATLAS_SCALE };
}
export function worldToAtlas(wx: number, wz: number): { x: number; z: number } {
  return { x: wx / ATLAS_SCALE + 50, z: wz / ATLAS_SCALE + 50 };
}

/** The 17 canonical road segments from src/overworld.c (OW_ROADS). */
export const OW_ROADS: Array<[string, string]> = [
  ['alderhelm', 'hearthcross'],
  ['hearthcross', 'ravensbridge'],
  ['ravensbridge', 'silverford'],
  ['silverford', 'barrowgate'],
  ['barrowgate', 'velmora-ruin'],
  ['ravensbridge', 'stormhaven'],
  ['stormhaven', 'hollow-quay'],
  ['hollow-quay', 'saltmere'],
  ['stormhaven', 'saltmere'],
  ['hearthcross', 'thornhollow'],
  ['thornhollow', 'thornwatch'],
  ['thornhollow', 'eastern-ford'],
  ['alderhelm', 'lamp-shore'],
  ['lamp-shore', 'mirrormere'],
  ['mirrormere', 'silverford'],
  ['alderhelm', 'highcrag'],
  ['highcrag', 'ironhold'],
];

export interface OverworldMarker {
  zoneId: string;            // 'town:<id>' or 'dungeon:<ruinId>'
  kind: 'town' | 'ruin';
  id: string;                // town id or ruins.json id
  name: string;
  shortName: string;
  region: string;
  description: string;
  atlasX: number;            // canonical or authored anchor on schematic % (0..100)
  atlasZ: number;
  worldX: number;
  worldZ: number;
  icon: number;              // icons_atlas cell col: 0 tower, 1 village, 2 ruin
  threat: number;            // 0 for towns, 1..5 skulls for ruins
  population?: number;
  typeLabel: string;
  town?: Town;
  ruin?: Ruin;
  spawnAtlas?: { x: number; z: number }; // point near road where you arrive when leaving
}

// Extra road links out to the off-road ruins so there is a visible trail to them.
export const EXTRA_RUIN_TRAILS: Array<{ from: { x: number; z: number }; to: { x: number; z: number } }> = [
  { from: { x: 71, z: 24 }, to: { x: 75, z: 31 } },   // Ironhold -> Embervein
  { from: { x: 50, z: 69 }, to: { x: 55, z: 64 } },   // Silverford -> Sunken Bell
  { from: { x: 84, z: 54 }, to: { x: 90, z: 52 } },   // Eastern Ford town -> Eastern Ford Ruin
  { from: { x: 50, z: 79 }, to: { x: 47, z: 84 } },   // Barrowgate town -> Last Gate Barrows
  { from: { x: 47, z: 46 }, to: { x: 51, z: 42 } },   // Alderhelm -> Spire Vault hill
  { from: { x: 22, z: 63 }, to: { x: 20, z: 70 } },   // Hollow Quay -> Crewless Berth cave
  { from: { x: 47, z: 84 }, to: { x: 42, z: 86 } },   // Last Gate -> Velmora ash road
];

function makeTownMarker(t: Town): OverworldMarker {
  const w = atlasToWorld(t.atlas.x, t.atlas.y);
  const big = t.type === 'capital' || t.type === 'stronghold' || t.type === 'port';
  return {
    zoneId: `town:${t.id}`,
    kind: 'town',
    id: t.id,
    name: t.name,
    shortName: t.name.replace(/^The /, ''),
    region: t.region,
    description: t.description,
    atlasX: t.atlas.x,
    atlasZ: t.atlas.y,
    worldX: w.x,
    worldZ: w.z,
    icon: big ? 0 : 1,
    threat: 0,
    population: t.population,
    typeLabel: t.type,
    town: t,
  };
}

// All 15 living settlements from towns.json; velmora-ruin is represented by the Mournstone Vault ruin marker
// at Velmora's exact canonical coordinate (42, 86).
export const TOWN_MARKERS: OverworldMarker[] = TOWNS.filter((t) => t.id !== 'velmora-ruin').map(makeTownMarker);

const ruinAtlasOverrides: Record<string, { x: number; z: number }> = {
  'velmora-mournstone-vault': { x: 42, z: 86 },   // exact canonical velmora-ruin atlas position
  'embervein-deep-seal': { x: 75, z: 31 },         // Ashen Marches (East of Ironhold)
  'sunken-bell-depths': { x: 55, z: 64 },          // Silverflow banks in Crownlands
  'eastern-ford': { x: 90, z: 52 },               // Eastern treeline of Thornwood
  'barrowgate-last-gate': { x: 47, z: 84 },        // King's Road into the Mournlands
  'spire-third-drawer': { x: 51, z: 42 },          // Hill of Crowns above Spire of the Circle
  'hollow-quay-berth': { x: 20, z: 70 },           // Stormreach southern berth coast
};

export const RUIN_MARKERS: OverworldMarker[] = RUINS.map((r) => {
  const pos = ruinAtlasOverrides[r.id] || { x: 50, z: 50 };
  const w = atlasToWorld(pos.x, pos.z);
  return {
    zoneId: `dungeon:${r.id}`,
    kind: 'ruin',
    id: r.id,
    name: r.id === 'velmora-mournstone-vault' ? 'Velmora & the Mournstone Vault' : r.name,
    shortName: r.id === 'velmora-mournstone-vault' ? 'Velmora' : r.name.split('&')[0].trim(),
    region: r.region,
    description: r.description,
    atlasX: pos.x,
    atlasZ: pos.z,
    worldX: w.x,
    worldZ: w.z,
    icon: 2,
    threat: r.threat,
    typeLabel: `Ruin · Threat ${r.threat}/5`,
    ruin: r,
  };
});

export const ALL_MARKERS: OverworldMarker[] = [...TOWN_MARKERS, ...RUIN_MARKERS];

export const MARKER_BY_ZONE: Record<string, OverworldMarker> = Object.fromEntries(
  ALL_MARKERS.map((m) => [m.zoneId, m]),
);

export const REGIONS: Array<{ name: string; color: string; tint: number; motto: string }> = [
  { name: 'Crownlands', color: '#5c6b43', tint: 0x8a9a62, motto: 'White stone, the Hill of Crowns, and the King\'s Road.' },
  { name: 'Stormreach', color: '#355266', tint: 0x4d7c96, motto: 'Salt, tar, and the western Sea of Storms.' },
  { name: 'Ashen Marches', color: '#5c4d48', tint: 0x8a6e62, motto: 'Dwarven holds, high peaks, and forge-smoke.' },
  { name: 'Thornwood', color: '#26402c', tint: 0x3f6b45, motto: 'Old trees that remember the Wardens\' debts.' },
  { name: 'Lake Mirrormere', color: '#2f5461', tint: 0x5a98a8, motto: 'The Still Lake shows not faces, but fates.' },
  { name: 'Mournlands', color: '#35323d', tint: 0x6c667c, motto: 'Ash, bone, and banners under a grey crown.' },
];

export function regionColor(region: string): string {
  return REGIONS.find((r) => r.name === region)?.color || '#4a4d58';
}

export function skulls(n: number): string {
  return n > 0 ? '☠'.repeat(n) : '';
}
