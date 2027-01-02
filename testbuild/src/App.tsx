import { useRef, useState, useCallback } from 'react';
import { GameScreen, GameScreenHandle } from './components/GameScreen';
import { MilestonesSection } from './components/MilestonesSection';
import { LoreCodex } from './components/LoreCodex';
import { SourceVault } from './components/SourceVault';
import { downloadFullSourceZip, buildCombinedSrcText, triggerTextDownload } from './source/sourceBundle';
import { Download, FileText, ExternalLink, Gamepad2, Skull, Map as MapIcon, Shield, Swords } from 'lucide-react';

function CrownTreeCrest({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 44" fill="none" aria-hidden>
      <path d="M20 2L36 8V22C36 32 28 39 20 42C12 39 4 32 4 22V8L20 2Z" fill="#5e1d22" stroke="#c7a55c" strokeWidth="1.8" />
      <path d="M19 32H21V23H19V32Z" fill="#e5c67b" />
      <ellipse cx="20" cy="20" rx="7" ry="6" fill="#e5c67b" />
      <path d="M12 13H28V10H25V8H23V10H21V7H19V10H17V8H15V10H12V13Z" fill="#ffd98a" />
    </svg>
  );
}

export default function App() {
  const gameRef = useRef<GameScreenHandle>(null);
  const [headerBusy, setHeaderBusy] = useState(false);
  const [headerMsg, setHeaderMsg] = useState('');

  const handleOpenSourceVault = useCallback(() => {
    document.getElementById('source')?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const handleHeaderZip = async () => {
    if (headerBusy) return;
    setHeaderBusy(true);
    setHeaderMsg('Building ZIP with all src text files...');
    try {
      await downloadFullSourceZip((m) => setHeaderMsg(m || 'Download ready!'));
    } catch (err) {
      console.error(err);
      setHeaderMsg('Could not build ZIP in this browser.');
    } finally {
      setHeaderBusy(false);
      setTimeout(() => setHeaderMsg(''), 6000);
    }
  };

  return (
    <div className="min-h-screen text-[#d8cfb8]">
      {/* Sticky Top Bar */}
      <header className="sticky top-0 z-40 border-b border-[#2a261c]/80 bg-[#090a0e]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <a href="#play" className="flex items-center gap-3">
            <CrownTreeCrest size={32} />
            <div className="leading-tight">
              <span className="font-title block text-base font-bold tracking-wider text-[#efe5cc] sm:text-lg">ALDERICH</span>
              <span className="font-mono-code block text-[9px] uppercase tracking-[0.25em] text-[#c7a55c]">The Grey Wind · PSX</span>
            </div>
          </a>

          <nav className="hidden items-center gap-6 text-sm text-[#bfb7a6] lg:flex">
            <a href="#play" className="transition hover:text-[#e8c97e]">Play</a>
            <a href="#milestones" className="transition hover:text-[#e8c97e]">Milestones</a>
            <a href="#atlas" className="transition hover:text-[#e8c97e]">Realm &amp; Lore</a>
            <a href="#source" className="transition hover:text-[#e8c97e]">Source Vault</a>
          </nav>

          <div className="flex items-center gap-2">
            <button
              onClick={() => triggerTextDownload('ALDERICH_SRC_FILES.txt', buildCombinedSrcText())}
              className="btn-ghost-gold hidden items-center gap-1.5 rounded-lg px-3 py-2 font-mono-code text-xs sm:inline-flex"
              title="Download every src file concatenated into one plain .txt text file"
            >
              <FileText className="h-3.5 w-3.5" /> src (.txt)
            </button>
            <button
              onClick={handleHeaderZip}
              disabled={headerBusy}
              className="btn-gold inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold sm:px-4 sm:text-sm disabled:opacity-60"
            >
              <Download className="h-4 w-4" />
              <span className="hidden sm:inline">{headerBusy ? 'Building...' : 'Download Source (.zip)'}</span>
              <span className="sm:hidden">Source</span>
            </button>
          </div>
        </div>
        {headerMsg && (
          <div className="border-t border-[#3a321e] bg-[#1d1810] py-1 text-center font-mono-code text-[11px] text-[#f0d28a]">{headerMsg}</div>
        )}
      </header>

      {/* Main Container */}
      <main className="mx-auto max-w-7xl px-4 sm:px-6">
        {/* Hero Intro */}
        <section className="pb-6 pt-8 sm:pt-12">
          <div className="flex flex-wrap items-center gap-2 font-mono-code text-[11px] uppercase tracking-widest text-[#c7a55c]">
            <span className="rounded border border-[#c7a55c]/35 bg-[#c7a55c]/10 px-2.5 py-1">Aquaslopper/Alderich-The-Game · Completed</span>
            <a
              href="https://github.com/Aquaslopper/Alderich-The-Game"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-[#323648] px-2.5 py-1 text-[#bfb7a6] transition hover:border-[#c7a55c]/60 hover:text-white"
            >
              <ExternalLink className="h-3 w-3" /> Original PS1 C repo ↗
            </a>
          </div>

          <h1 className="font-title mt-4 text-3xl font-extrabold leading-tight tracking-tight text-[#f3ead5] sm:text-5xl lg:text-6xl">
            ALDERICH: <span className="text-[#d8b25e]">THE GREY WIND</span>
          </h1>
          <p className="mt-4 max-w-4xl text-lg leading-relaxed text-[#c3baa8] sm:text-xl">
            The agents built a courtyard and an empty heightmap, then stalled forever on GitHub Actions. Here is the game they were trying to make — a complete Souls-like dark fantasy chronicle playable right here at native{' '}
            <strong className="text-[#f1e6cc]">320×240 PS1 resolution</strong>, wearing the repo&apos;s actual{' '}
            <strong className="text-[#f1e6cc]">4-bit 15-colour VRAM sprites</strong> and canonical Year 412/413 lore.
          </p>

          <div className="mt-5 flex flex-wrap gap-2 font-mono-code text-xs text-[#d6ccb7]">
            {[
              '15 settlements to enter', '7 canonical ruins', 'All 17 artifacts in-game',
              '2-phase Crowned Lich boss', 'DualShock gamepads supported', 'src files included in download',
            ].map((s) => (
              <span key={s} className="rounded-full bg-[#171a24] px-3 py-1 text-[11px] ring-1 ring-[#2e3344]">{s}</span>
            ))}
          </div>
        </section>

        {/* Playable Game Front & Center */}
        <section id="play" className="scroll-mt-24 pb-6">
          <GameScreen ref={gameRef} onOpenSourceVault={handleOpenSourceVault} />

          {/* Quick Play Guide + Controls */}
          <div className="mt-5 grid gap-4 lg:grid-cols-[1.15fr_1fr]">
            <div className="stone-panel rounded-xl p-5">
              <h3 className="font-title flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-[#e6c576]">
                <Gamepad2 className="h-4 w-4" /> How to finish Alderich (5 minutes or 2 hours — your choice)
              </h3>
              <ol className="mt-3 space-y-2 text-[15px] leading-snug text-[#c6bdac]">
                <li className="flex gap-2.5">
                  <span className="font-mono-code text-xs font-bold text-[#c7a55c]">01</span>
                  <span><strong>Start in Alderhelm.</strong> Walk with <kbd className="rounded bg-[#242837] px-1.5 py-0.5 font-mono-code text-[11px]">WASD</kbd>, talk with <kbd className="rounded bg-[#242837] px-1.5 py-0.5 font-mono-code text-[11px]">E</kbd> (Cross). Rest at the Far Lantern with a Lamp-Keeper to save &amp; refill flasks.</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="font-mono-code text-xs font-bold text-[#c7a55c]">02</span>
                  <span><strong>Take the King&apos;s Road.</strong> Leave by the South Gate (or press <kbd className="rounded bg-[#242837] px-1.5 py-0.5 font-mono-code text-[11px]">M</kbd> for the canonical map and ride anywhere). Reach Hearthcross on the roads south.</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="font-mono-code text-xs font-bold text-[#c7a55c]">03</span>
                  <span><strong>Find Sunblade in the Barrow Road barrows</strong> (east of Barrowgate, marked on the map — or click &quot;Loot Sunblade&quot; in Milestones below). Equip Smith upgrades and Wards.</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="font-mono-code text-xs font-bold text-[#c7a55c]">04</span>
                  <span><strong>Descend into Velmora</strong> in the southern Mournlands (or press &quot;Fight The Crowned Lich&quot; below) and decide the fate of the Iron Crown and the Mournstone.</span>
                </li>
              </ol>
            </div>

            <div className="stone-panel rounded-xl p-5">
              <h3 className="font-title flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-[#e6c576]">
                <Gamepad2 className="h-4 w-4" /> PlayStation Pad → Keyboard
              </h3>
              <div className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                <div className="flex items-center gap-2 rounded-lg bg-[#12151e] px-3 py-2 ring-1 ring-[#282d3d]">
                  <span className="font-bold text-[#ffb7ea]">□</span> <span className="text-[#d8cfb8]">Attack</span>
                  <span className="ml-auto font-mono-code text-xs text-[#c7a55c]">J / Click</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-[#12151e] px-3 py-2 ring-1 ring-[#282d3d]">
                  <span className="font-bold text-[#ff9a9a]">○</span> <span className="text-[#d8cfb8]">Dodge Roll</span>
                  <span className="ml-auto font-mono-code text-xs text-[#c7a55c]">Space</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-[#12151e] px-3 py-2 ring-1 ring-[#282d3d]">
                  <span className="font-bold text-[#9ec8ff]">✕</span> <span className="text-[#d8cfb8]">Talk / Enter</span>
                  <span className="ml-auto font-mono-code text-xs text-[#c7a55c]">E</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-[#12151e] px-3 py-2 ring-1 ring-[#282d3d]">
                  <span className="font-bold text-[#9ef0c4]">△</span> <span className="text-[#d8cfb8]">Guard</span>
                  <span className="ml-auto font-mono-code text-xs text-[#c7a55c]">Hold K</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-[#12151e] px-3 py-2 ring-1 ring-[#282d3d]">
                  <span className="font-mono-code text-xs font-bold text-[#cbd5e1]">L1/R1</span> <span className="text-[#d8cfb8]">Lock / Spell</span>
                  <span className="ml-auto font-mono-code text-xs text-[#c7a55c]">Tab / F</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-[#12151e] px-3 py-2 ring-1 ring-[#282d3d]">
                  <span className="font-mono-code text-xs font-bold text-[#cbd5e1]">START</span> <span className="text-[#d8cfb8]">Menu / Map</span>
                  <span className="ml-auto font-mono-code text-xs text-[#c7a55c]">Esc / M</span>
                </div>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-[#9b927f]">
                Souls tips from the repo&apos;s <code className="font-mono-code">game.c</code>: enemies telegraph in windup then recover — strike during recovery for a golden <strong>COUNTER</strong> hit (27 vs 18 damage). Drink flasks with <code className="font-mono-code">R</code>. Or press the DualShock buttons right under the screen!
              </p>
            </div>
          </div>
        </section>

        {/* Milestones */}
        <MilestonesSection onDemo={(step) => gameRef.current?.milestone(step)} />

        {/* Divider */}
        <div className="gold-rule my-2" />

        {/* Lore Codex */}
        <LoreCodex onEnterZone={(zoneId) => gameRef.current?.warp(zoneId)} />

        <div className="gold-rule my-2" />

        {/* Source Vault */}
        <SourceVault />

        {/* Bottom CTA banner */}
        <section className="stone-panel my-12 flex flex-col items-center justify-between gap-6 rounded-2xl p-7 text-center md:flex-row md:p-10 md:text-left">
          <div>
            <div className="flex flex-wrap justify-center gap-2 md:justify-start">
              <span className="inline-flex items-center gap-1 font-mono-code text-xs text-[#c7a55c]"><Skull className="h-3.5 w-3.5" /> PSX Souls-like</span>
              <span className="inline-flex items-center gap-1 font-mono-code text-xs text-[#c7a55c]"><MapIcon className="h-3.5 w-3.5" /> Canonical map</span>
              <span className="inline-flex items-center gap-1 font-mono-code text-xs text-[#c7a55c]"><Shield className="h-3.5 w-3.5" /> Full source</span>
              <span className="inline-flex items-center gap-1 font-mono-code text-xs text-[#c7a55c]"><Swords className="h-3.5 w-3.5" /> Boss done</span>
            </div>
            <h3 className="font-title mt-2 text-2xl font-bold text-[#f2e8d1]">One zip. Game, C code, and every src file as text.</h3>
            <p className="mt-2 max-w-2xl text-base text-[#b3aa98]">
              Includes <code className="font-mono-code text-xs">src/</code> plus <code className="font-mono-code text-xs">src-as-text/*.txt</code>, <code className="font-mono-code text-xs">ALDERICH_SRC_FILES.txt</code>, and the original PS1 C repository in <code className="font-mono-code text-xs">original-psx/</code>.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row md:flex-col">
            <button onClick={handleHeaderZip} disabled={headerBusy} className="btn-gold inline-flex items-center justify-center gap-2 rounded-lg px-5 py-3 font-semibold">
              <Download className="h-4 w-4" /> {headerBusy ? 'Building ZIP...' : 'Download Full Source (.zip)'}
            </button>
            <button onClick={() => triggerTextDownload('ALDERICH_SRC_FILES.txt', buildCombinedSrcText())} className="btn-ghost-gold inline-flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm">
              <FileText className="h-4 w-4" /> Just the src (.txt)
            </button>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#24212a] py-8 text-center font-mono-code text-xs text-[#837b6f]">
        <p>ALDERICH: THE GREY WIND · Built from <a className="text-[#c7a55c] hover:underline" href="https://github.com/Aquaslopper/Alderich-The-Game" target="_blank" rel="noreferrer">Aquaslopper/Alderich-The-Game</a> and canonical lore from Aquaslopper/Alderich.</p>
        <p className="mt-1 text-[11px] text-[#5f5a52]">Original PS1 target: MIPS R3000A · 320×240 NTSC · PSn00bSDK C11 · Unofficial fan/continuation build.</p>
      </footer>
    </div>
  );
}
