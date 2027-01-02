import * as THREE from 'three';
import { NpcInstance, NpcRole, Interactable } from './zones';
import { Billboarding } from './sprites';
import { PS1Assets } from './ps1Renderer';
import { HERO_HEIGHT_UNITS, HERO_HALF_W_UNITS } from './constants';

export interface NpcSpec {
  role: NpcRole;
  name?: string;
  title?: string;
  npcKey?: string;
  texKey?: string;
  townId: string;
  x: number;
  z: number;
  facing?: number;
}

const DEFAULT_TEX: Record<NpcRole, string> = {
  warden: 'npc_warden',
  lampkeeper: 'npc_lampkeeper',
  merchant: 'npc_merchant',
  smith: 'npc_smith',
  priest: 'npc_priest',
  innkeeper: 'npc_merchant',
};

const DEFAULT_TITLE: Record<NpcRole, string> = {
  warden: 'Warden of the Watch',
  lampkeeper: 'Lamp-Keeper',
  merchant: 'Market Merchant',
  smith: 'Anvil Smith',
  priest: 'Sanctum Priest',
  innkeeper: 'Inn-Keeper',
};

export function placeNpc(
  assets: PS1Assets,
  root: THREE.Group,
  npcs: NpcInstance[],
  interactables: Interactable[],
  heightAt: (x: number, z: number) => number,
  spec: NpcSpec,
): NpcInstance {
  const texKey = spec.texKey || DEFAULT_TEX[spec.role];
  const quadH = HERO_HEIGHT_UNITS * 0.96;
  const quadW = quadH * (HERO_HALF_W_UNITS * 2 / HERO_HEIGHT_UNITS) * 0.94;
  const sprite = new Billboarding(assets, texKey, 'hero', quadW, quadH);
  const y = heightAt(spec.x, spec.z);
  sprite.root.position.set(spec.x, y, spec.z);
  root.add(sprite.root);

  const npc: NpcInstance = {
    index: npcs.length,
    role: spec.role,
    npcKey: spec.npcKey,
    name: spec.name || DEFAULT_TITLE[spec.role],
    title: spec.title || DEFAULT_TITLE[spec.role],
    texKey,
    townId: spec.townId,
    x: spec.x,
    z: spec.z,
    y,
    facing: spec.facing || 0,
    sprite,
    swayPhase: Math.random() * Math.PI * 2,
  };
  npcs.push(npc);
  interactables.push({
    id: `npc_${npc.index}`,
    type: 'npc',
    x: spec.x, y, z: spec.z,
    radius: 5.6,
    label: `TALK TO ${npc.name.toUpperCase()}`,
    npcIndex: npc.index,
  });
  return npc;
}
