import { Play, Check, ShieldAlert, Sparkles, Compass, Home, MessageSquareText, Skull, Swords, Crown } from 'lucide-react';

interface MilestonesSectionProps {
  onDemo: (step: string) => void;
}

const COMPLETED_STEPS = [
  {
    step: '2.3',
    code: 'Step 2.3',
    title: 'Overworld Encounters & Seamless Zone Entry',
    icon: Compass,
    bullets: [
      'All 15 living settlements + Velmora & 6 more canonical ruins placed on a 3D heightmap realm using towns.json / ruins.json coordinates.',
      'Walking up prompts CROSS: ENTER <NAME> with seamless fade transitions, biome Grey Wind fog, wandering wolves, and roadside Far Lanterns.',
      'Full realm map (M) with icons from overworld_icons_atlas and fast travel along the 17 canonical roads.',
    ],
    warpLabel: 'Stand at Hearthcross Gate',
  },
  {
    step: '3.1',
    code: 'Step 3.1',
    title: 'Village Architecture & Reusable Settlement Builder',
    icon: Home,
    bullets: [
      'Data-driven ZONE_SETTLEMENT builder seeded by town id, population, type and region — never a separate engine per town.',
      'Timber-and-stone cottages with slate/thatch gable roofs and lit lattice windows, stone wells, market stalls, banners, lantern posts, harbour cogs, and the 43 Veil lamps at Lamp Shore.',
      'Every town\'s actual notable landmarks from towns.json built in 3D (Hall of the Sun, Spire of the Circle, Serrick\'s Stone with the knife in grey stone, Maren\'s Kiln...).',
    ],
    warpLabel: 'Walk Alderhelm Streets',
  },
  {
    step: '3.2',
    code: 'Step 3.2',
    title: 'Dialogue, Lamp-Keeper Rest & Lore Scrolls',
    icon: MessageSquareText,
    bullets: [
      'Classic PS1 gothic dialogue box with ornamental border, character portraits and typewriter text.',
      'Wardens, Lamp-Keepers, Smiths, Merchants, Priests and Innkeepers — plus canonical figures Maren the Lampwright, Warden Cassa, Thane Borin Stonehand, High Matron Elira, Archmage Vell and Kerrin of the Quays.',
      'Rest at a Far Lantern to heal HP/MP, refill flasks, respawn foes and write to a Memory Card save.',
    ],
    warpLabel: 'Talk at the Far Lantern',
  },
  {
    step: '4.1',
    code: 'Step 4.1',
    title: 'Caves & Dungeons (Subterranean Template)',
    icon: Skull,
    bullets: [
      'ZONE_CAVE / ZONE_DUNGEON grid room-and-corridor builder with 7 themed ruins driven by ruins.json.',
      'Damp cavern rock and mossy crypt ashlar walls, stalagmites, gothic trim, iron portcullis with a lever puzzle, sarcophagi and glowing rune altars.',
      'Tight claustrophobic PS1 Grey Wind fog and flickering pooled point-light torch braziers.',
    ],
    warpLabel: 'Descend Embervein Cave',
  },
  {
    step: '4.2',
    code: 'Step 4.2',
    title: 'Enemy Variety, Loot Chests & Equipment Menu',
    icon: Swords,
    bullets: [
      '6+ enemy archetypes using authentic PS1 palette-swapped CLUTs (Skeletons, Ash Wraiths, Corrupted Wardens, Grey Wights) plus low-poly 3D Wolves & Mournland Hounds.',
      'Chests drop the real artifacts.json items — all 17 canonical artifacts can be found — with real stats and passives (Sunblade doubles damage to the undead!).',
      'START pause menu for weapons, 2 ward slots, Grimoire spells from spells.json, Chronicle and lore descriptions with powers and curses.',
    ],
    warpLabel: 'Loot Sunblade in Barrowgate',
  },
  {
    step: '4.3',
    code: 'Step 4.3',
    title: 'First Major Boss: Velmora — The Crowned Lich',
    icon: Crown,
    bullets: [
      'Custom 6-pose boss sprite sheet built through the repo\'s own 15-colour median-cut CLUT quantizer (boss_atlas.png).',
      'Shimmering fog gate entry, full-width bottom boss bar using the ui_atlas flourish and twin-tower seals, VANQUISHED banner on victory.',
      'Two phases: heavy greatsword cleaves, soul-orb volleys, Ash Wraith summons and Grey Wind shockwave rings — ending in the Iron Crown / Mournstone choice.',
    ],
    warpLabel: 'Fight The Crowned Lich Now',
  },
];

export function MilestonesSection({ onDemo }: MilestonesSectionProps) {
  return (
    <section id="milestones" className="scroll-mt-24 py-16 sm:py-20">
      <div className="mb-8 max-w-3xl">
        <p className="font-mono-code text-xs uppercase tracking-[0.25em] text-[#c7a55c]">Recovered from WORK.md</p>
        <h2 className="font-title mt-2 text-3xl font-bold text-[#e8dfca] sm:text-4xl">Six milestones they never checked off.</h2>
        <p className="mt-3 text-lg leading-relaxed text-[#b5ad9c]">
          Every button below jumps directly to the part of the disc that proves it works — no wiki-walking required.
        </p>
      </div>

      {/* Why it stalled — factual callout from repo files */}
      <div className="mb-10 rounded-xl border border-[#8e2b2b]/35 bg-gradient-to-r from-[#221316]/90 to-[#12131b]/90 p-5 sm:p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:gap-5">
          <ShieldAlert className="h-7 w-7 shrink-0 text-[#d5655d]" />
          <div className="space-y-2 text-[15px] leading-relaxed text-[#c8bfaf] sm:text-base">
            <p className="font-title font-semibold text-[#f1d8d4]">Why the agents could not finish it</p>
            <p>
              We read the repository history and runbooks. It reached <strong className="text-white">35 commits</strong> with <strong className="text-white">no release</strong>, and{' '}
              <code className="font-mono-code text-sm text-[#ffb9b0]">work.md</code> still left <strong>Steps 2.3, 3.1, 3.2, 4.1, 4.2 and 4.3 unchecked</strong>.
              Their <code className="font-mono-code text-sm">AGENTS.md</code> forbade local compilation inside the sandbox (<em>&quot;DO NOT run npm, pip install psn00bsdk, cmake, or make... All compilation happens exclusively inside .github/workflows/build.yml&quot;</em>), while <code className="font-mono-code text-sm">work.md</code> ordered one tiny milestone per PR and strict <code className="font-mono-code text-sm">git diff</code> checks on regenerated 4-bit CLUT headers.
            </p>
            <p className="text-[#a69d8d]">
              So they looped on courtyard boxes, sprite pivots and hex-array diffs — shipping an Overworld heightmap and a single Sentinel duel, and never a game.
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2 font-mono-code text-[11px]">
          <span className="rounded bg-emerald-500/10 px-2.5 py-1 text-emerald-300 ring-1 ring-emerald-500/25">[x] Step 1.1 64×128 hero sprites (repo)</span>
          <span className="rounded bg-emerald-500/10 px-2.5 py-1 text-emerald-300 ring-1 ring-emerald-500/25">[x] Step 2.1 Upstream JSON sync (repo)</span>
          <span className="rounded bg-emerald-500/10 px-2.5 py-1 text-emerald-300 ring-1 ring-emerald-500/25">[x] Step 2.2 Overworld heightmap (repo)</span>
          <span className="rounded bg-[#c7a55c]/15 px-2.5 py-1 text-[#f0d38a] ring-1 ring-[#c7a55c]/40 inline-flex items-center gap-1"><Sparkles className="h-3 w-3" /> Finished by us below ↓</span>
        </div>
      </div>

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {COMPLETED_STEPS.map((s) => {
          const Icon = s.icon;
          return (
            <article key={s.step} className="stone-panel flex flex-col rounded-xl p-6 transition hover:ring-1 hover:ring-[#c7a55c]/45">
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-flex items-center gap-2 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 font-mono-code text-xs font-semibold text-emerald-300">
                  <Check className="h-3.5 w-3.5" /> {s.code}
                </span>
                <Icon className="h-5 w-5 text-[#c7a55c]" />
              </div>
              <h3 className="font-title text-lg font-bold leading-snug text-[#efe6d2]">{s.title}</h3>
              <ul className="mt-3 flex-1 space-y-2 text-[15px] leading-snug text-[#b5ad9d]">
                {s.bullets.map((b, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-1 text-[#c7a55c]">•</span>
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
              <button
                onClick={() => onDemo(s.step)}
                className="btn-gold mt-5 flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold"
              >
                <Play className="h-3.5 w-3.5 fill-current" /> {s.warpLabel}
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
