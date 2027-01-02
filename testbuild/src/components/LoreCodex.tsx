import { useState, useMemo } from 'react';
import {
  TOWNS, RUINS, MONSTERS, ARTIFACTS, HERO_CLASSES, SPELLS, FACTIONS,
  OW_ROADS, TOWN_BY_ID, REGIONS, SPELL_BY_ID, ATLAS_SCALE, regionColor,
} from '../data/lore';
import { MapPin, Skull, Shield, Swords, Sparkles, Flag, Play, Search, Compass } from 'lucide-react';

interface LoreCodexProps {
  onEnterZone: (zoneId: string) => void;
}

type Tab = 'towns' | 'ruins' | 'monsters' | 'artifacts' | 'heroes' | 'factions';

const IN_GAME_MONSTERS = new Set([
  'wolf', 'dire-wolf', 'skeleton', 'wraith', 'mournland-revenant', 'grey-wight', 'crowned-lich',
]);
const IMPLEMENTED_SPELLS = new Set(['sunlance', 'hand-of-the-inferno', 'veil-of-the-still-lake', 'word-of-the-bound-seal']);

export function LoreCodex({ onEnterZone }: LoreCodexProps) {
  const [tab, setTab] = useState<Tab>('towns');
  const [selectedTownId, setSelectedTownId] = useState('alderhelm');
  const [selectedRuinId, setSelectedRuinId] = useState('velmora-mournstone-vault');
  const [q, setQ] = useState('');
  const [svcTab, setSvcTab] = useState<'inn' | 'market' | 'faith' | 'defence'>('inn');
  const [monsterCat, setMonsterCat] = useState<string>('all');

  const selectedTown = TOWN_BY_ID[selectedTownId] || TOWNS[0];
  const selectedRuin = RUINS.find((r) => r.id === selectedRuinId) || RUINS[0];

  const filteredTowns = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return TOWNS;
    return TOWNS.filter((t) => (t.name + t.region + t.type + t.description).toLowerCase().includes(s));
  }, [q]);

  const filteredMonsters = useMemo(() => {
    const s = q.trim().toLowerCase();
    return MONSTERS.filter((m) => {
      if (monsterCat !== 'all' && m.category !== monsterCat) return false;
      if (!s) return true;
      return (m.name + m.description + m.loot.join(' ')).toLowerCase().includes(s);
    });
  }, [q, monsterCat]);

  const filteredArtifacts = useMemo(() => {
    const s = q.trim().toLowerCase();
    return ARTIFACTS.filter((a) => !s || (a.name + a.power + (a.curse || '') + a.description).toLowerCase().includes(s));
  }, [q]);

  // SVG map helpers (atlas 0..100 -> 0..440)
  const sx = (ax: number) => ax * 4.4;
  const sy = (az: number) => az * 4.4;

  return (
    <section id="atlas" className="scroll-mt-24 py-16 sm:py-20">
      <div className="mb-8 max-w-3xl">
        <p className="font-mono-code text-xs uppercase tracking-[0.25em] text-[#c7a55c]">Canonical World of Alderich</p>
        <h2 className="font-title mt-2 text-3xl font-bold text-[#e8dfca] sm:text-4xl">16 settlements, 7 ruins, 17 relics.</h2>
        <p className="mt-3 text-lg leading-relaxed text-[#b5ad9c]">
          Everything in this Codex comes verbatim from <code className="font-mono-code text-base text-[#e2c377]">Aquaslopper/Alderich</code> (<code className="font-mono-code text-base">data/upstream/*.json</code>) — and you can jump straight into the place you read about.
        </p>
      </div>

      {/* Realm Map + Settlement/Ruin Inspector */}
      <div className="stone-panel mb-10 grid overflow-hidden rounded-2xl lg:grid-cols-[1.05fr_1fr]">
        {/* SVG Map */}
        <div className="relative border-b border-[#2b2f3e] bg-[#0d1117] p-4 lg:border-b-0 lg:border-r">
          <div className="mb-2 flex items-center justify-between font-mono-code text-[10px] uppercase tracking-widest text-[#9f967f]">
            <span className="inline-flex items-center gap-1.5"><Compass className="h-3.5 w-3.5 text-[#c7a55c]" /> Keeper&apos;s Schematic Atlas (atlas.x / atlas.y)</span>
            <span>Click any pin</span>
          </div>
          <div className="mx-auto max-w-[520px]">
            <svg viewBox="-8 -8 456 456" className="w-full select-none rounded-lg ring-1 ring-[#2a3140]">
              <defs>
                <radialGradient id="mapBg" cx="50%" cy="45%" r="65%">
                  <stop offset="0%" stopColor="#1b2630" />
                  <stop offset="100%" stopColor="#0d131b" />
                </radialGradient>
              </defs>
              <rect x="-8" y="-8" width="456" height="456" fill="url(#mapBg)" rx="8" />

              {/* Soft stylised landmass silhouette behind canonical pins */}
              <path
                d="M62 45 C140 25, 290 22, 362 68 C412 115, 420 215, 392 290 C366 365, 286 408, 196 400 C104 392, 72 342, 82 268 C88 214, 50 130, 62 45 Z"
                fill="#1d2a26" opacity="0.9" />
              {/* Mournlands southern tint */}
              <path d="M105 292 C180 280, 275 285, 362 300 L358 392 L110 392 Z" fill="#252430" opacity="0.75" />
              {/* Western Sea label & Lake Mirrormere */}
              <ellipse cx={sx(61)} cy={sy(40)} rx={22} ry={17} fill="#1f465c" opacity="0.9" stroke="#3e7894" strokeWidth="1" />
              <text x={sx(61)} y={sy(40) + 2} textAnchor="middle" fontSize="7.5" fill="#9bd4e8" fontFamily="serif" letterSpacing="1">MIRRORMERE</text>
              <text x="30" y="250" fontSize="10" fill="#5687a8" fontFamily="serif" transform="rotate(-82 30 250)" letterSpacing="4">SEA OF STORMS</text>

              {/* Graticule */}
              {[20, 40, 60, 80].map((g) => (
                <g key={g} stroke="rgba(210,195,150,0.07)" strokeWidth="1">
                  <line x1={sx(g)} y1={0} x2={sx(g)} y2={440} />
                  <line x1={0} y1={sy(g)} x2={440} y2={sy(g)} />
                </g>
              ))}

              {/* Canonical roads */}
              {OW_ROADS.map(([aId, bId]) => {
                const a = TOWN_BY_ID[aId], b = TOWN_BY_ID[bId];
                if (!a || !b) return null;
                return (
                  <line
                    key={aId + bId}
                    x1={sx(a.atlas.x)} y1={sy(a.atlas.y)}
                    x2={sx(b.atlas.x)} y2={sy(b.atlas.y)}
                    stroke="#c7a55c" strokeWidth="1.7" strokeOpacity="0.48" strokeDasharray="4 2"
                  />
                );
              })}

              {/* Region legend chips overlaid bottom-left? Clean on map side */}

              {/* Town pins */}
              {TOWNS.map((t) => {
                const isRuinTown = t.id === 'velmora-ruin';
                const isSel = (isRuinTown && selectedTownId === t.id) || selectedTownId === t.id;
                const x = sx(t.atlas.x), y = sy(t.atlas.y);
                const col = isRuinTown ? '#9e88b8' : regionColor(t.region) === '#26402c' ? '#9ad4a0' : '#f2dca0';
                return (
                  <g
                    key={t.id}
                    onClick={() => setSelectedTownId(t.id)}
                    className="cursor-pointer"
                  >
                    <circle cx={x} cy={y} r={isSel ? 11 : 8} fill={isSel ? 'rgba(199,165,92,0.25)' : 'transparent'} />
                    <circle cx={x} cy={y} r={t.type === 'capital' ? 5.2 : 3.8} fill={col} stroke="#0d1117" strokeWidth="1.5" />
                    <text
                      x={x} y={y - 8} textAnchor="middle"
                      fontSize={t.type === 'capital' ? '10' : '8.5'}
                      fontFamily="serif" fontWeight={t.type === 'capital' ? 'bold' : 'normal'}
                      fill={isSel ? '#ffe29a' : '#dfd5be'} stroke="#0b0e14" strokeWidth="2.2" paintOrder="stroke"
                    >
                      {t.name.replace(' (the Ruin)', '').replace(/^The /, '')}
                    </text>
                  </g>
                );
              })}

              {/* Ruins off-set pins for non-town ruins */}
              {[
                { id: 'embervein-deep-seal', name: 'Embervein', x: 75, y: 31 },
                { id: 'sunken-bell-depths', name: 'Sunken Bell', x: 55, y: 64 },
                { id: 'barrowgate-last-gate', name: 'Last Gate', x: 47, y: 84 },
                { id: 'spire-third-drawer', name: '3rd Drawer', x: 51, y: 42 },
                { id: 'hollow-quay-berth', name: 'Crewless Berth', x: 20, y: 70 },
              ].map((rp) => {
                const x = sx(rp.x), y = sy(rp.y);
                const active = selectedRuinId === rp.id && tab === 'ruins';
                return (
                  <g key={rp.id} onClick={() => { setSelectedRuinId(rp.id); setTab('ruins'); }} className="cursor-pointer">
                    <rect x={x - 4} y={y - 4} width="8" height="8" transform={`rotate(45 ${x} ${y})`} fill={active ? '#ff6b5e' : '#d87a6e'} stroke="#0d1117" strokeWidth="1.5" />
                    <text x={x} y={y + 13} textAnchor="middle" fontSize="7.5" fill="#e8b5a8" fontFamily="serif" stroke="#0b0e14" strokeWidth="2" paintOrder="stroke">
                      {rp.name}
                    </text>
                  </g>
                );
              })}

              {/* Compass rose bottom-left */}
              <g transform="translate(32, 396)">
                <circle r="18" fill="rgba(12,16,22,0.8)" stroke="#8e7645" strokeWidth="1" />
                <polygon points="0,-14 4,0 0,14 -4,0" fill="#c7a55c" />
                <text y="-21" textAnchor="middle" fontSize="9" fill="#e8d49a" fontFamily="serif">N</text>
              </g>
            </svg>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {REGIONS.map((r) => (
              <span key={r.name} className="inline-flex items-center gap-1.5 rounded bg-[#171b24] px-2 py-0.5 font-mono-code text-[10px] text-[#c8c0af] ring-1 ring-white/5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: r.tint ? '#' + r.tint.toString(16).padStart(6, '0') : '#888' }} />
                {r.name}
              </span>
            ))}
          </div>
        </div>

        {/* Right inspector */}
        <div className="p-6 sm:p-8">
          {tab === 'ruins' ? (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-mono-code text-xs uppercase tracking-widest text-[#e38b80]">
                  <Skull className="h-4 w-4" /> {selectedRuin.threatLabel}
                </span>
                <span className="font-mono-code text-xs text-[#8f887a]">{selectedRuin.region}</span>
              </div>
              <h3 className="font-title mt-2 text-2xl font-bold text-[#f2e9d4] sm:text-3xl">{selectedRuin.name}</h3>
              <p className="mt-3 text-lg leading-relaxed text-[#d3cab8]">{selectedRuin.description}</p>
              <div className="mt-5 space-y-3 text-sm leading-relaxed">
                <div className="rounded-lg bg-[#12151e] p-3 ring-1 ring-white/5">
                  <p className="font-mono-code text-[10px] uppercase tracking-widest text-[#c7a55c]">Defence</p>
                  <p className="mt-1 text-[#d5cdbb]">{selectedRuin.defence}</p>
                </div>
                <div className="rounded-lg bg-[#12151e] p-3 ring-1 ring-white/5">
                  <p className="font-mono-code text-[10px] uppercase tracking-widest text-[#8fc4ff]">Access</p>
                  <p className="mt-1 text-[#d5cdbb]">{selectedRuin.access}</p>
                </div>
                <div className="rounded-lg border border-[#8e2b2b]/30 bg-[#1e1214]/70 p-3">
                  <p className="font-mono-code text-[10px] uppercase tracking-widest text-[#f09a8f]">The Price</p>
                  <p className="mt-1 italic text-[#e8c6c0]">{selectedRuin.price}</p>
                </div>
              </div>
              <button
                onClick={() => onEnterZone(`dungeon:${selectedRuin.id}`)}
                className="btn-gold mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-semibold sm:w-auto"
              >
                <Play className="h-4 w-4 fill-current" /> Descend into this Ruin in the Game
              </button>
            </div>
          ) : (
            <div>
              <div className="flex flex-wrap items-center gap-2 font-mono-code text-xs text-[#9f9684]">
                <span className="rounded bg-[#1e2230] px-2 py-0.5 text-[#c7a55c] ring-1 ring-[#c7a55c]/30">{selectedTown.region}</span>
                <span className="uppercase">{selectedTown.type}</span>
                {selectedTown.population > 0 && <span>· Pop. {selectedTown.population.toLocaleString()}</span>}
              </div>
              <h3 className="font-title mt-2 text-2xl font-bold text-[#f2e9d4] sm:text-3xl">{selectedTown.name}</h3>
              <p className="mt-3 text-lg leading-relaxed text-[#d3cab8]">{selectedTown.description}</p>

              <div className="mt-4 flex flex-wrap gap-1.5">
                {selectedTown.notable.map((n) => (
                  <span key={n} className="inline-flex items-center gap-1 rounded-md bg-[#1a1e2b] px-2.5 py-1 font-mono-code text-[11px] text-[#e3d7ba] ring-1 ring-[#c7a55c]/20">
                    <MapPin className="h-3 w-3 text-[#c7a55c]" /> {n}
                  </span>
                ))}
              </div>

              <div className="mt-5">
                <div className="flex flex-wrap gap-1.5">
                  {(['inn', 'market', 'faith', 'defence'] as const).map((k) => (
                    <button
                      key={k}
                      onClick={() => setSvcTab(k)}
                      className={`rounded-md px-2.5 py-1 font-mono-code text-xs capitalize transition ${svcTab === k ? 'bg-[#c7a55c] font-semibold text-[#15110a]' : 'bg-[#181c27] text-[#bdb4a2] hover:text-white'}`}
                    >
                      {k}
                    </button>
                  ))}
                </div>
                <div className="mt-2 min-h-[76px] rounded-lg bg-[#11141d] p-3.5 text-[15px] leading-relaxed text-[#ddd4c2] ring-1 ring-[#2b3142]">
                  {selectedTown.services[svcTab]}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono-code text-[11px] text-[#8e8677]">
                  Atlas ({selectedTown.atlas.x}, {selectedTown.atlas.y}) → world ({(selectedTown.atlas.x - 50) * ATLAS_SCALE}, {(selectedTown.atlas.y - 50) * ATLAS_SCALE})
                </p>
                <button
                  onClick={() => onEnterZone(selectedTown.id === 'velmora-ruin' ? 'dungeon:velmora-mournstone-vault' : `town:${selectedTown.id}`)}
                  className="btn-gold inline-flex items-center gap-2 rounded-lg px-4 py-2.5 font-semibold"
                >
                  <Play className="h-4 w-4 fill-current" />
                  {selectedTown.id === 'velmora-ruin' ? 'Enter Velmora Dungeon' : `Enter ${selectedTown.name} in Game`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {([
            ['towns', `Settlements (${TOWNS.length})`, MapPin],
            ['ruins', `Ruins (${RUINS.length})`, Skull],
            ['monsters', `Monsters (${MONSTERS.length})`, Swords],
            ['artifacts', `Artifacts (${ARTIFACTS.length})`, Shield],
            ['heroes', `Classes & Spells (${HERO_CLASSES.length}+${SPELLS.length})`, Sparkles],
            ['factions', `Factions (${FACTIONS.length})`, Flag],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => { setTab(id); setQ(''); }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition sm:text-sm ${tab === id ? 'bg-[#c7a55c] font-semibold text-[#16120a]' : 'border border-[#333848] bg-[#151823] text-[#c8c0ae] hover:border-[#c7a55c]/50'}`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
        {['towns', 'monsters', 'artifacts'].includes(tab) && (
          <label className="flex items-center gap-2 rounded-lg border border-[#333848] bg-[#11141d] px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-[#8f887a]" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tab === 'towns' ? 'Search settlements or regions...' : tab === 'monsters' ? 'Search monsters, loot...' : 'Search relics, curses...'}
              className="w-48 bg-transparent text-sm text-[#eee5d0] placeholder-[#777064] focus:outline-none"
            />
          </label>
        )}
      </div>

      {tab === 'towns' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {filteredTowns.map((t) => (
            <button
              key={t.id}
              onClick={() => { setSelectedTownId(t.id); setTab('towns'); window.scrollTo({ top: document.getElementById('atlas')!.offsetTop - 70, behavior: 'smooth' }); }}
              className={`rounded-xl border p-4 text-left transition ${selectedTownId === t.id ? 'border-[#c7a55c] bg-[#1d1b17]' : 'border-[#2b3040] bg-[#12151e] hover:border-[#c7a55c]/50'}`}
            >
              <div className="flex items-center justify-between font-mono-code text-[10px] uppercase text-[#a89d87]">
                <span>{t.region}</span>
                <span>{t.atlas.x}, {t.atlas.y}</span>
              </div>
              <h4 className="font-title mt-1 font-bold text-[#efe5cf]">{t.name}</h4>
              <p className="mt-1 line-clamp-2 text-sm text-[#a9a08f]">{t.description}</p>
            </button>
          ))}
        </div>
      )}

      {tab === 'ruins' && (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {RUINS.map((r) => (
            <div key={r.id} className={`stone-panel flex flex-col rounded-xl p-5 ${selectedRuinId === r.id ? 'ring-1 ring-[#c7a55c]/60' : ''}`}>
              <div className="flex items-center justify-between font-mono-code text-xs text-[#e89a8e]">
                <span>{r.threatLabel}</span>
                <span className="text-[#948b7c]">{r.region}</span>
              </div>
              <h4 className="font-title mt-2 font-bold text-[#efe5cf]">{r.name}</h4>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-[#b6ad9c]">{r.description}</p>
              <div className="mt-4 flex gap-2">
                <button
                  onClick={() => onEnterZone(`dungeon:${r.id}`)}
                  className="btn-gold flex-1 rounded-lg px-3 py-2 text-xs font-semibold"
                >
                  Enter Dungeon ▶
                </button>
                <button
                  onClick={() => { setSelectedRuinId(r.id); window.scrollTo({ top: document.getElementById('atlas')!.offsetTop - 70, behavior: 'smooth' }); }}
                  className="btn-ghost-gold rounded-lg px-3 py-2 text-xs"
                >
                  Details
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'monsters' && (
        <div>
          <div className="mb-4 flex flex-wrap gap-2">
            {['all', ...MONSTERS.reduce<string[]>((acc, m) => (acc.includes(m.category) ? acc : [...acc, m.category]), [])].map((cat) => (
              <button
                key={cat}
                onClick={() => setMonsterCat(cat)}
                className={`rounded-md px-2.5 py-1 font-mono-code text-xs capitalize ${monsterCat === cat ? 'bg-[#c7a55c] text-black font-semibold' : 'bg-[#171a24] text-[#bfb7a5]'}`}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredMonsters.map((m) => (
              <div key={m.id} className={`rounded-xl border p-4 ${IN_GAME_MONSTERS.has(m.id) || m.id === 'hollow-dummy' ? 'border-[#c7a55c]/35 bg-[#161823]' : 'border-[#262b38] bg-[#11131b]'}`}>
                <div className="flex items-start justify-between gap-2">
                  <h4 className="font-title font-bold text-[#eee4cd]">{m.name}</h4>
                  <span className="rounded bg-[#232837] px-2 py-0.5 font-mono-code text-[10px] text-[#c7bda6]">{m.category}</span>
                </div>
                <p className="mt-1.5 text-sm text-[#b8b09e]">{m.description}</p>
                <div className="mt-3 flex flex-wrap gap-2 font-mono-code text-[10px] text-[#9fa8c0]">
                  <span className="rounded bg-black/30 px-2 py-0.5">{m.hd} HD</span>
                  <span className="rounded bg-black/30 px-2 py-0.5">AC {m.ac}</span>
                  <span className="rounded bg-black/30 px-2 py-0.5">SPD {m.speed}</span>
                </div>
                <p className="mt-2 font-mono-code text-[10px] text-[#9c927e]">Loot: {m.loot.join(', ')}</p>
                {IN_GAME_MONSTERS.has(m.id) && (
                  <span className="mt-3 inline-block rounded bg-emerald-500/10 px-2 py-0.5 font-mono-code text-[10px] text-emerald-300 ring-1 ring-emerald-500/30">
                    Fights you in-game ✓
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'artifacts' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredArtifacts.map((a) => {
            const tierCol = a.tier === 'Legendary' ? 'text-[#ffd76e] bg-[#ffd76e]/10 border-[#ffd76e]/30' : a.tier === 'Greater' ? 'text-[#c4b5fd] bg-[#c4b5fd]/10 border-[#c4b5fd]/25' : 'text-[#d6b892] bg-[#d6b892]/10 border-[#d6b892]/25';
            return (
              <div key={a.id} className="stone-panel flex flex-col rounded-xl p-5">
                <div className="flex items-center justify-between">
                  <span className={`rounded-md border px-2 py-0.5 font-mono-code text-[10px] font-semibold uppercase ${tierCol}`}>{a.tier} · {a.type}</span>
                  <span className="font-mono-code text-[10px] text-emerald-300/80">In-game item</span>
                </div>
                <h4 className="font-title mt-2.5 text-lg font-bold text-[#f2e8d2]">{a.name}</h4>
                <p className="mt-1.5 text-sm italic text-[#c7bead]">{a.description}</p>
                <div className="mt-3 border-t border-[#2a2e3d] pt-2.5 text-xs leading-relaxed text-[#d5cbb8]">
                  <span className="font-semibold text-[#e2c377]">Power:</span> {a.power}
                </div>
                {a.curse && (
                  <p className="mt-2 text-xs leading-relaxed text-[#e0958b]"><span className="font-semibold">Curse:</span> {a.curse}</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'heroes' && (
        <div className="space-y-10">
          <div>
            <h3 className="font-title mb-4 text-xl font-bold text-[#efe5cf]">13 Hero Classes (heroes.json)</h3>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {HERO_CLASSES.map((h) => (
                <div key={h.id} className="rounded-xl border border-[#2a2f3e] bg-[#12151e] p-4">
                  <div className="flex items-center justify-between">
                    <h4 className="font-title font-bold text-[#f0e6ce]">{h.class}</h4>
                    <span className="rounded bg-[#232a3b] px-2 py-0.5 font-mono-code text-[10px] text-[#9fc4ff]">{h.sphere}</span>
                  </div>
                  <p className="mt-1.5 italic text-[#d5c5a0]">&ldquo;{h.oath}&rdquo;</p>
                  <p className="mt-1 text-sm text-[#aba290]">{h.description}</p>
                  <p className="mt-2 font-mono-code text-[10px] text-[#8f9eb8]">
                    Spells: {h.startingSpells.map((id) => SPELL_BY_ID[id]?.name || id).join(', ')}
                  </p>
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3 className="font-title mb-4 text-xl font-bold text-[#efe5cf]">{SPELLS.length} Spells of the Nine Spheres (spells.json)</h3>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {SPELLS.map((s) => (
                <div key={s.id} className={`rounded-xl border p-4 ${IMPLEMENTED_SPELLS.has(s.id) ? 'border-[#c7a55c]/45 bg-[#1b1922]' : 'border-[#292e3c] bg-[#11141c]'}`}>
                  <div className="flex items-center justify-between">
                    <h4 className="font-title font-bold text-[#efe5cf]">{s.name}</h4>
                    <span className="rounded bg-[#232837] px-2 py-0.5 font-mono-code text-[10px] text-[#c4d2ff]">{s.sphere} · {s.mana} MP</span>
                  </div>
                  <p className="mt-1.5 text-sm text-[#bfb6a5]">{s.description}</p>
                  <p className="mt-2 text-xs text-[#e2c377]">{s.effect}</p>
                  {IMPLEMENTED_SPELLS.has(s.id) && (
                    <p className="mt-2 font-mono-code text-[10px] text-emerald-300">Castable in-game (F / R1){s.id !== 'sunlance' ? ' via Tome of the First Circle' : ''}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'factions' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FACTIONS.map((f) => (
            <div key={f.id} className="rounded-xl border border-[#2a2f3e] bg-[#12151e] p-5">
              <div className="flex items-center justify-between font-mono-code text-[10px] text-[#b0a58c]">
                <span>{f.type}</span>
                <span>{f.alignment}</span>
              </div>
              <h4 className="font-title mt-1.5 font-bold text-[#f0e6d0]">{f.name}</h4>
              <p className="mt-1 text-xs text-[#c7a55c]">Sigil: {f.sigil} · Leader: {f.leader}</p>
              <p className="mt-2 text-sm leading-relaxed text-[#b8b09f]">{f.description}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
