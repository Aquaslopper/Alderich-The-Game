import { NpcInstance } from './zones';
import { DialogueGraph, DialogueNode, NpcDialogueContext } from './uiTypes';
import { TOWN_BY_ID, RUINS, PRESS, ARTIFACT_BY_ID, FACTIONS } from '../data/lore';

/** Packs strings into readable dialogue pages that always fit the 320x240 box. */
export function paginateLines(lines: string[], maxChars = 148): string[] {
  const out: string[] = [];
  let buf = '';
  for (const raw of lines) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const candidates = buf ? [buf, clean] : [clean];
    const joined = buf ? `${buf} ${clean}` : clean;
    if (joined.length <= maxChars) {
      buf = joined;
      void candidates;
    } else {
      if (buf) { out.push(buf); buf = ''; }
      // Hard chunk long strings by words
      const words = clean.split(' ');
      let cur = '';
      for (const w of words) {
        if ((cur + (cur ? ' ' : '') + w).length > maxChars) {
          out.push(cur);
          cur = w;
        } else {
          cur = (cur ? cur + ' ' : '') + w;
        }
      }
      buf = cur;
    }
  }
  if (buf) out.push(buf);
  return out.length ? out : ['...'];
}

export function makeLoreGraph(speaker: string, title: string, lines: string[], texKey = 'hero_atlas'): DialogueGraph {
  const pages = paginateLines(lines);
  const nodes: Record<string, DialogueNode> = {};
  pages.forEach((p, i) => {
    const id = i === 0 ? 'lore0' : `lore${i}`;
    nodes[id] = {
      id,
      speaker: i === 0 ? speaker : title,
      title: i === 0 ? title : 'Chronicle',
      texKey,
      pages: [p],
      next: i < pages.length - 1 ? `lore${i + 1}` : undefined,
    };
  });
  return { start: 'lore0', nodes };
}

function buildShopNode(npc: NpcInstance, ctx: NpcDialogueContext): DialogueNode {
  const choices: Array<{ label: string; action?: string; next?: string }> = [];
  choices.push({
    label: `Veil Draught Flask (20 crowns) [${ctx.flasks}/${ctx.maxFlasks}]`,
    action: 'buy_flask',
  });
  if (!ctx.ownedWeapons.includes('anvil-blade')) {
    choices.push({ label: 'Deep Anvil Falchion (90 crowns)', action: 'buy_blade' });
  }
  choices.push({ label: 'Mirrormere Salt Tincture · MP (18c)', action: 'buy_mp' });
  choices.push({ label: 'Enough for now.', next: 'start' });
  return {
    id: 'shop',
    speaker: npc.name,
    title: 'Market Stalls',
    texKey: npc.texKey,
    pages: [],
    choices,
  };
}

function buildTemperNode(npc: NpcInstance, ctx: NpcDialogueContext): DialogueNode {
  const maxed = ctx.weaponLevel >= 5;
  const cost = 40 + ctx.weaponLevel * 30;
  return {
    id: 'temper',
    speaker: npc.name,
    title: 'Forge & Temper',
    texKey: npc.texKey,
    pages: [],
    choices: [
      {
        label: maxed ? 'Blade fully tempered (+30 ATK)' : `Temper Blade +6 ATK (${cost} crowns)`,
        action: maxed ? undefined : 'temper',
        next: maxed ? undefined : undefined,
      },
      { label: 'Back to questions.', next: 'start' },
    ],
  };
}

export function buildNpcDialogue(npc: NpcInstance, ctx: NpcDialogueContext): DialogueGraph {
  const town = TOWN_BY_ID[npc.townId];
  const region = town?.region || 'Crownlands';
  const notable0 = town?.notable[0] || 'the old stones';

  // Special canonical characters first
  if (npc.npcKey === 'maren') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          town.services.inn,
          `In Year 412 we set forty-three clay lamps adrift on the Still Lake at Mirrormere — and I still burn oil in this kiln every dusk.`,
          `The Shrine here keeps Mira's mercy. ${town.services.faith}.`,
        ]),
        choices: [
          { label: 'Rest at the Far Lantern (Heal & Save)', action: 'rest_lantern' },
          { label: 'Ask about Tobin\'s Grey Lamp', next: ctx.flags.marenLampDone ? 'tobinAgain' : 'tobinOffer' },
          { label: 'Farewell.', next: undefined },
        ],
      },
      tobinOffer: {
        id: 'tobinOffer', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'One of the forty-three lamps is marked with the name Tobin. It burned grey without heat and drifted against the current toward the southern shore.',
          'Alderhelm\'s riders demanded it. I refused them. But a sworn blade walking south... take it. Perhaps it wants to be carried home.',
        ]),
        onEnter: undefined,
        choices: [
          { label: 'Accept The Grey Lamp', action: 'maren_give_lamp', next: 'tobinDone' },
          { label: 'Leave it in your keeping.', action: 'close' },
        ],
      },
      tobinDone: {
        id: 'tobinDone', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'Whether it carries a soul, or something wearing a name, is Unresolved.',
          'Keep it close. In Velmora the dead answer to names they remember.',
        ]),
      },
      tobinAgain: {
        id: 'tobinAgain', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'You carry Tobin\'s lamp. Whether it carries a soul, or something wearing a name, remains Unresolved.',
          'When the grey wind rises in the Mournlands, watch how its wick leans.',
        ]),
      },
    };
    // Trim 'start' page choices close label consistency: closing handled by choices without next -> engine closes
    return { start: 'start', nodes };
  }

  if (npc.npcKey === 'cassa') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'I keep Thornwood\'s eastern marches — answering to no duke but the land. Elowen\'s bow was found snapped against a root at the treeline.',
          `Warden strength in ${town.name}: ${town.services.defence}.`,
        ]),
        choices: [
          { label: 'Ask about the Year 412 tragedy', next: 'lore412' },
          { label: 'Train in Warden footwork', action: ctx.flags.wardenTrained ? undefined : 'warden_train', next: 'trained' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      lore412: {
        id: 'lore412', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'In Fademoon 412 the grey wind came through Eastern Ford. Serrick held the gap alone, and three Wardens were lost holding it.',
          'The barrow beneath the ford stirs again. Something in it still hums when the wind blows — find the sunken barrow marked on the eastern map.',
        ]),
      },
      trained: {
        id: 'trained', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          ctx.flags.wardenTrained
            ? 'Your feet already know the Root-Step. Watch their shoulders during windup, and roll into the recovery.'
            : 'Light on the root, heavy on the steel. (Learned Warden Footwork: rolls cost 20% less stamina!)',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.npcKey === 'borin') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: 'Thane of the Embervein Clans', texKey: npc.texKey,
        pages: paginateLines([
          'We weigh iron at Highcrag and work it here at the Anvil Gate. But since Fademoon the forge-fire has burned three shades greyer.',
          'The Deep Seal below is not for merchant pickaxes. The Crown may weigh our iron; it may not open the deep.',
        ]),
        choices: [
          { label: 'Open Forge Tempering', next: 'temper' },
          { label: 'Ask about the Deep Seal', next: 'seal' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      seal: {
        id: 'seal', speaker: npc.name, title: 'Thane of the Embervein Clans', texKey: npc.texKey,
        pages: paginateLines([
          'The iron-and-coal seam that feeds the Anvil Gate — and the thing sealed in its lower workings since the Second Age.',
          'Entry costs half in coin, half in names. Find the Embervein Deep Seal on the eastern slopes of the Ashen Marches — and count your delvers.',
        ]),
      },
      temper: buildTemperNode(npc, ctx),
    };
    return { start: 'start', nodes };
  }

  if (npc.npcKey === 'elira') {
    const blessCount = ctx.flagNumbers.blessCount || 0;
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'By Solvar of the Light and Mira\'s mercy. The Grey Wind is not a rumour, traveller; it is weather from under a grave.',
          `Here in ${town.name}: ${town.services.faith}.`,
        ]),
        choices: [
          { label: 'Pray at the altar (Free HP & MP heal)', action: 'pray_heal' },
          blessCount < 4
            ? { label: 'Offer 45 Crowns: Solvar\'s Blessing (+15 HP)', action: 'pray_bless' }
            : { label: 'You bear Solvar\'s full blessing.', next: 'maxBless' },
          { label: 'Ask about the Sanctum', next: 'sanctum' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      maxBless: {
        id: 'maxBless', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines(['The sun-disc has given all its warmth it can give to one living soul. Spend your crowns at the smith instead.']),
      },
      sanctum: {
        id: 'sanctum', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'Velmora fell in the Lich Wars, and the Iron Crown with it. Its last sorcerer refused death — they call him The Crowned Lich.',
          'If you go south, take steel blessed by Solvar. Light burns what the grey crown raises.',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.npcKey === 'vell') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'The Circle of the Spheres charters nine: Air, Earth, Fire, Water, Spirit, Mind, Body, Light — and the Dark, which we license on paper and forbid in blood.',
          `Defence of the Circle: ${town.services.defence}.`,
        ]),
        choices: [
          { label: 'Ask of the Tome of the First Circle', next: 'tome' },
          { label: 'Meditate with the Archmage (Restore MP)', action: 'pray_mana' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      tome: {
        id: 'tome', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'Its pages are never the same twice. A leaf of it is locked below this very Spire — in the Third Drawer Vault, right behind that lower door.',
          'But there is a leaf I do not speak of in daylight. Nine names were written on it. Seven were struck through. The last two... one of them is mine.',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.npcKey === 'kerrin') {
    const broadsheets = PRESS.filter((p) => p.type === 'broadsheet item').slice(0, 4);
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: 'Keeper of The True Word Press', texKey: npc.texKey,
        pages: paginateLines([
          'I keep the Hollow Quay desk and weigh every far-shore figure on this shore\'s beam. Weighed twice, entered once.',
          `Around here: ${town.services.market}`,
        ]),
        choices: [
          { label: 'Read the True Word Broadsheets', next: 'press1' },
          { label: 'Rest on the quay benches (Heal & Save)', action: 'rest_inn' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      press1: {
        id: 'press1', speaker: 'The True Word Press', title: broadsheets[0].status, texKey: npc.texKey,
        pages: paginateLines([
          `Issue item: "${broadsheets[0].name}" [${broadsheets[0].status}]. ${broadsheets[0].charge}`,
          'Press Charter: refuse at the tally table any sheet that cannot say whose words it carries.',
        ]),
        next: 'press2',
      },
      press2: {
        id: 'press2', speaker: 'The True Word Press', title: broadsheets[1].status, texKey: npc.texKey,
        pages: paginateLines([
          `From the boards: "${broadsheets[1].name}" — ${broadsheets[1].description}`,
        ]),
        next: 'press3',
      },
      press3: {
        id: 'press3', speaker: 'The True Word Press', title: broadsheets[2].status, texKey: npc.texKey,
        pages: paginateLines([
          `"${broadsheets[2].name}" (${broadsheets[2].status}). And the crow debt: "${broadsheets[3].name}" — ${broadsheets[3].status}.`,
          'Ours are printed in the same ink as the far shore\'s. That is the Charter.',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  // Standard role-based dialogues
  if (npc.role === 'lampkeeper') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `Rest your sword arm, traveller. This Far Lantern burns low and steady — and the Grey Wind cannot pass its circle easily.`,
          `Beds in ${town.name}: ${town.services.inn}`,
        ]),
        choices: [
          { label: 'Rest by the Far Lantern (Heal, Refill & Save)', action: 'rest_lantern' },
          { label: 'Ask of the Grey Wind & Velmora', next: 'wind' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      wind: {
        id: 'wind', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'When Fademoon came in Year 412, lamps burned grey in Mirrormere and three Wardens died at the Eastern Ford.',
          'In the south, in Velmora, The Crowned Lich gathers banners under a grey crown of bone. They say the Iron Crown itself lies in his vault.',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.role === 'warden') {
    const ruinNear = RUINS.find((r) => r.region === region) || RUINS[0];
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `${town.name} holds the ${region} road. Watch your step past the walls — wolves and worse move in the mist.`,
          `Garrison watch: ${town.services.defence}`,
        ]),
        choices: [
          { label: 'Ask about nearby ruins', next: 'ruin' },
          { label: 'Hear road advice', next: 'advice' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      ruin: {
        id: 'ruin', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `Beyond town the old ruins are rated in crowns of bone. Take ${ruinNear.name}: threat ${ruinNear.threat} of 5 — ${ruinNear.description}`,
          `Its price is written plain: ${ruinNear.price}`,
        ]),
      },
      advice: {
        id: 'advice', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'Strike with Square (J) and watch green stamina bar. Guard with Triangle (K) or press Space (Circle) to roll through a windup.',
          'When an enemy slams and pauses in recovery, strike then for a heavy COUNTER hit! Press M for the canonical Realm Map.',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.role === 'merchant') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `Coin on the counter, crowns in your purse! Market word in ${town.name}: ${town.services.market}`,
        ]),
        choices: [
          { label: 'Trade at my stall (Buy)', next: 'shop' },
          { label: `Hear word of ${notable0}`, next: 'rumor' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      shop: buildShopNode(npc, ctx),
      rumor: {
        id: 'rumor', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `${notable0} is the landmark folk ask after here. ${town.description}`,
          `For a roof: ${town.services.inn}`,
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.role === 'smith') {
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `Iron does not lie. Bring me crowns and I'll beat your edge back into an argument the dead understand.`,
          `Market weight here: ${town.services.market}`,
        ]),
        choices: [
          { label: 'Temper my blade (Weapon Upgrade)', next: 'temper' },
          { label: 'Ask about Sunblade & steel', next: 'sun' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
      temper: buildTemperNode(npc, ctx),
      sun: {
        id: 'sun', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          'Against bone and wraiths, ordinary iron chips quick. They say Sunblade still lies in the barrows south along the Barrow Road — or bought by mercenaries at Barrowgate.',
          'Barrowgate guards The Last Gate, and the dead do not cross it. They stand in the ash and look at it.',
        ]),
      },
    };
    return { start: 'start', nodes };
  }

  if (npc.role === 'priest') {
    const blessCount = ctx.flagNumbers.blessCount || 0;
    const nodes: Record<string, DialogueNode> = {
      start: {
        id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
        pages: paginateLines([
          `Peace to the living and mercy to the dead. ${town.services.faith}`,
        ]),
        choices: [
          { label: 'Pray at the altar (Free HP & MP heal)', action: 'pray_heal' },
          blessCount < 4
            ? { label: 'Offer 45 Crowns: Blessing (+15 Max HP)', action: 'pray_bless' }
            : { label: 'You bear the altar\'s full blessing.', action: undefined },
          { label: 'Ask for healing waters', action: 'buy_mp' },
          { label: 'Farewell.', action: 'close' },
        ],
      },
    };
    return { start: 'start', nodes };
  }

  // Innkeeper
  const nodes: Record<string, DialogueNode> = {
    start: {
      id: 'start', speaker: npc.name, title: npc.title, texKey: npc.texKey,
      pages: paginateLines([
        `${town.services.inn}`,
      ]),
      choices: [
        { label: 'Take a bed (Rest, Refill Flasks & Save)', action: 'rest_inn' },
        { label: 'Ask for news', next: 'news' },
        { label: 'Farewell.', action: 'close' },
      ],
    },
    news: {
      id: 'news', speaker: npc.name, title: npc.title, texKey: npc.texKey,
      pages: paginateLines([
        `${town.services.market}`,
        `Guards here stand as: ${town.services.defence}`,
      ]),
    },
  };
  return { start: 'start', nodes };
}

export function artifactName(id: string): string {
  return ARTIFACT_BY_ID[id]?.name || id;
}

export const FACTION_QUOTES = FACTIONS;
