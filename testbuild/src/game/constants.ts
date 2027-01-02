// Constants and balance tables adapted from the PS1 repo (game.c, game.h, render.c)
// with all frame timings preserved in frames at 60 Hz.

export const FPS = 60;
export const SCREEN_W = 320;
export const SCREEN_H = 240;

// Grey Wind mist from src/render.c (#define MIST_R 24, MIST_G 27, MIST_B 35)
export const MIST_RGB: [number, number, number] = [24, 27, 35];
export const MIST_HEX = '#181b23';

// game.h timing constants (frames at 60 Hz)
export const ALD_ATTACK_DURATION = 24;
export const ALD_ROLL_DURATION = 24;
export const ALD_ROLL_IFRAME_FIRST = 20;
export const ALD_ROLL_IFRAME_LAST = 6;
export const ALD_GUARD_RECOIL = 8;
export const ALD_ENEMY_WINDUP = 36;
export const ALD_ENEMY_RECOVER = 30;
export const ALD_HITSTOP_FRAMES = 3;

// game.c combat constants
export const PLAYER_MAX_HEALTH = 100;
export const PLAYER_MAX_STAMINA = 100;
export const PLAYER_MAX_MP = 60;
export const ATTACK_COST = 25;
export const ROLL_COST = 20;
export const GUARD_COST = 18;
export const GUARD_DAMAGE_PERCENT = 20;
export const STAMINA_DELAY = 45; // frames before stamina regen resumes
export const SWORD_DAMAGE = 18;
export const COUNTER_DAMAGE = 27;

export const F_SEC = (frames: number) => frames / FPS;

// Dimensions in Three.js world units (hero content box is 87 units tall in render.c).
export const HERO_HEIGHT_UNITS = 2.45;
export const HERO_HALF_W_UNITS = HERO_HEIGHT_UNITS * (92 / 87) * 0.5;
export const SENTINEL_HEIGHT_UNITS = 2.85;

export type EnemyKind = 'sentinel' | 'hound' | 'boss';

export interface EnemyArchetype {
  id: string;
  name: string;
  kind: EnemyKind;
  tex: string;               // texture key (for sentinel billboards or boss)
  height: number;            // world units height of billboard
  widthScale: number;        // multiplier on render.c width/height ratio
  hp: number;
  speed: number;             // units per second
  damage: number;
  aggroRange: number;
  attackRange: number;
  windupSec: number;
  recoverSec: number;
  cooldownSec: number;
  undead: boolean;
  ghostly?: boolean;
  coins: [number, number];
  lore: string;
}

export const ENEMY_ARCHETYPES: Record<string, EnemyArchetype> = {
  'hollow-sentinel': {
    id: 'hollow-sentinel',
    name: 'Hollow Sentinel',
    kind: 'sentinel',
    tex: 'enemy_sentinel',
    height: 2.85,
    widthScale: 1.0,
    hp: 78,
    speed: 3.6,
    damage: 12, // ENEMY_STRIKE_DAMAGE 12 in game.c
    aggroRange: 27,
    attackRange: 3.3,
    windupSec: F_SEC(ALD_ENEMY_WINDUP),
    recoverSec: F_SEC(ALD_ENEMY_RECOVER) * 1.5,
    cooldownSec: 0.65,
    undead: false,
    coins: [8, 16],
    lore: 'The armoured guardian from the Outer Gate courtyard build. It still marches beside Far Lanterns.',
  },
  wolf: {
    id: 'wolf',
    name: 'Wolf',
    kind: 'hound',
    tex: 'hound_brown',
    height: 1.5,
    widthScale: 1,
    hp: 38,
    speed: 6.2,
    damage: 9,
    aggroRange: 26,
    attackRange: 2.5,
    windupSec: 0.44,
    recoverSec: 0.55,
    cooldownSec: 0.7,
    undead: false,
    coins: [4, 9],
    lore: 'Pack hunters of the northern marches. (monsters.json · Wolf, 2 HD)',
  },
  'mournland-hound': {
    id: 'mournland-hound',
    name: 'Mournland Hound',
    kind: 'hound',
    tex: 'hound_ash',
    height: 1.85,
    widthScale: 1,
    hp: 66,
    speed: 7.4,
    damage: 13,
    aggroRange: 32,
    attackRange: 2.9,
    windupSec: 0.4,
    recoverSec: 0.5,
    cooldownSec: 0.6,
    undead: false,
    coins: [9, 18],
    lore: 'A hound the size of a pony, hunting where the ash never settles. (monsters.json · Dire Wolf)',
  },
  skeleton: {
    id: 'skeleton',
    name: 'Skeleton',
    kind: 'sentinel',
    tex: 'enemy_skeleton',
    height: 2.7,
    widthScale: 1.0,
    hp: 54,
    speed: 3.3,
    damage: 13,
    aggroRange: 28,
    attackRange: 3.2,
    windupSec: 0.55,
    recoverSec: 0.65,
    cooldownSec: 0.6,
    undead: true,
    coins: [10, 20],
    lore: 'Bone knights of the Mournlands. Resistant to piercing. (monsters.json · Skeleton)',
  },
  wraith: {
    id: 'wraith',
    name: 'Ash Wraith',
    kind: 'sentinel',
    tex: 'enemy_wraith',
    height: 2.95,
    widthScale: 1.05,
    hp: 64,
    speed: 4.6,
    damage: 14,
    aggroRange: 32,
    attackRange: 3.3,
    windupSec: 0.5,
    recoverSec: 0.7,
    cooldownSec: 0.5,
    undead: true,
    ghostly: true,
    coins: [14, 24],
    lore: 'A dead thing that has forgotten its body and kept its hunger. (monsters.json · Wraith)',
  },
  'corrupted-warden': {
    id: 'corrupted-warden',
    name: 'Corrupted Warden',
    kind: 'sentinel',
    tex: 'enemy_revenant',
    height: 2.95,
    widthScale: 1.02,
    hp: 108,
    speed: 3.9,
    damage: 17,
    aggroRange: 32,
    attackRange: 3.5,
    windupSec: 0.62,
    recoverSec: 0.75,
    cooldownSec: 0.65,
    undead: true,
    coins: [18, 32],
    lore: 'Once a border Warden; now a Mournland Revenant that marches under fallen banners.',
  },
  'grey-wight': {
    id: 'grey-wight',
    name: 'Grey Wight',
    kind: 'sentinel',
    tex: 'enemy_wight',
    height: 3.05,
    widthScale: 1.05,
    hp: 132,
    speed: 3.5,
    damage: 19,
    aggroRange: 32,
    attackRange: 3.5,
    windupSec: 0.7,
    recoverSec: 0.85,
    cooldownSec: 0.7,
    undead: true,
    coins: [24, 42],
    lore: 'A Velmoran dead who still wears the grey band of the Mourning. (monsters.json · Grey Wight)',
  },
};

export interface WeaponDef {
  id: string;
  name: string;
  damage: number;
  sunblade?: boolean;
  windWave?: boolean;
  desc: string;
}

export const WEAPONS: Record<string, WeaponDef> = {
  'iron-sword': {
    id: 'iron-sword',
    name: 'Kingsroad Longsword',
    damage: SWORD_DAMAGE,
    desc: 'A sworn blade of the realm, issued at the Outer Gate. Steady and true.',
  },
  'anvil-blade': {
    id: 'anvil-blade',
    name: 'Deep Anvil Falchion',
    damage: 30,
    desc: 'Forge-weighted steel from the Anvil Gate. Heavy enough to split a bone helm.',
  },
  'snapped-bow': {
    id: 'snapped-bow',
    name: 'The Snapped Bow of Elowen',
    damage: 26,
    windWave: true,
    desc: 'Though strung for a bow, its carved stave cuts like an oath — and hums when the grey wind blows, loosing a wind-blade on every swing.',
  },
  sunblade: {
    id: 'sunblade',
    name: 'Sunblade',
    damage: 38,
    sunblade: true,
    desc: 'Burns with Solvar\'s light; bane of the undead. DOUBLE DAMAGE to the undead.',
  },
};

// Passive bonuses for equippable wards/relics (equip up to 2 at once).
export const WARD_EFFECTS: Record<string, string> = {
  'tome-first-circle': 'Unlocks all four Grimoire spells (Inferno, Still Lake heal, Bound Seal) and +20 Max MP.',
  'amulet-solvar': 'Turns aside shadow: -15% damage taken. Kills against the undead restore 6 HP.',
  'rune-of-aldur': '+30 Max Stamina and guarding costs 30% less stamina.',
  'boots-traveler': 'Faster stride: +25% movement speed on roads and open country.',
  'sunken-bell': 'Its ring stirs the banks of the Silverflow: +25% melee damage against undead.',
  'brams-lantern': 'Shows the dead as they were in life: +20% sword reach and wider hit arcs.',
  'far-lantern': 'Steady flame without oil: regenerates MP over time and lights dark crypts around you.',
  'sea-lords-sextant': 'Reads the stars and the fate of the sea: reveals every settlement and ruin on your Realm Map (M).',
  'wardens-horn': 'Warden spirit: dodge rolls travel further and cost 30% less stamina.',
  'hearthstone-hesta': 'Fuel-less hearth: Veil Draught flasks restore 75 HP instead of 45.',
  'grey-lamp': 'Tobin\'s grey wick: +20 Max MP, and Veil Draught flasks also restore 20 MP.',
  'cartographers-compass': 'Points toward the road you most need: compass shows your Chronicle objective and all nearby ruins.',
  'roll-of-nine-hearths': 'Greenmoon Compact: resting at any Far Lantern grants a lasting warm ember that slowly mends wounds.',
  'iron-crown': 'Commands the loyalty of the free houses: +40 Max HP, +30 Max Stamina, +15% attack power.',
  mournstone: 'Drinks the life of the land: spells cost half MP and deal +60% damage, +60 Max MP, but -20 Max HP.',
};

export interface SpellDef {
  id: string;
  name: string;
  sphere: string;
  manaCost: number;
  needsTome?: boolean;
  color: number;
  desc: string;
  effect: string;
}

export const SPELL_DEFS: SpellDef[] = [
  {
    id: 'sunlance',
    name: 'Sunlance',
    sphere: 'Light',
    manaCost: 16,
    color: 0xffe27a,
    desc: 'A spear of blessed light strikes from the heavens.',
    effect: 'Launches a lance of light. Double damage against the undead.',
  },
  {
    id: 'hand-of-the-inferno',
    name: 'Hand of the Inferno',
    sphere: 'Fire',
    manaCost: 18,
    needsTome: true,
    color: 0xff6a2a,
    desc: 'A wreath of flame engulfs a foe.',
    effect: 'Hurls a fireball that bursts in a wide ring of flame on impact.',
  },
  {
    id: 'veil-of-the-still-lake',
    name: 'Veil of the Still Lake',
    sphere: 'Water',
    manaCost: 20,
    needsTome: true,
    color: 0x7ad8ff,
    desc: 'Cool waters close wounds and wash away poison.',
    effect: 'Mends your wounds immediately, restoring HP.',
  },
  {
    id: 'word-of-the-bound-seal',
    name: 'Word of the Bound Seal',
    sphere: 'Spirit',
    manaCost: 22,
    needsTome: true,
    color: 0xc8b8ff,
    desc: 'Holds one undead in the spot where it stands.',
    effect: 'Binds every enemy around you in place for 3 seconds.',
  },
];

export const CLASS_OPTIONS = [
  {
    id: 'knight',
    label: 'Knight',
    sheet: 'hero_atlas',
    oath: 'Shield the weak, heed the Crown.',
    sphere: 'Body',
    bonus: '+20 Max HP and +10 Max Stamina. Steadfast in heavy armour.',
    hp: 120,
    mp: 50,
    st: 110,
  },
  {
    id: 'paladin',
    label: 'Paladin',
    sheet: 'hero_atlas',
    oath: 'Wield the sun against the dark.',
    sphere: 'Light',
    bonus: 'Sunlance costs 25% less MP and deals bonus light damage to the undead.',
    hp: 110,
    mp: 70,
    st: 100,
  },
  {
    id: 'witch-hunter',
    label: 'Witch-hunter',
    sheet: 'hero_atlas',
    oath: 'No dead thing walks by my leave.',
    sphere: 'Light',
    bonus: '+15% sword damage and faster stamina recovery.',
    hp: 105,
    mp: 65,
    st: 105,
  },
];
