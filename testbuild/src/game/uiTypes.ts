export interface DialogueChoice {
  label: string;
  next?: string;
  action?: string;
}

export interface DialogueNode {
  id: string;
  speaker: string;
  title: string;
  texKey: string;       // sprite sheet key for portrait
  pages: string[];
  next?: string;
  choices?: DialogueChoice[];
  onEnter?: string;     // one-shot engine action on entering node
}

export interface DialogueGraph {
  start: string;
  nodes: Record<string, DialogueNode>;
}

export interface NpcDialogueContext {
  crowns: number;
  flasks: number;
  maxFlasks: number;
  weaponLevel: number;
  ownedArtifacts: string[];
  ownedWeapons: string[];
  flags: Record<string, boolean>;
  flagNumbers: Record<string, number>;
  bossSlain: boolean;
}
