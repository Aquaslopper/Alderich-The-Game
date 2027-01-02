import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef, useCallback } from 'react';
import { GameEngine } from '../game/engine';
import { InputManager, Action } from '../game/input';
import { audio } from '../game/audio';
import { ALL_MARKERS, TOWN_MARKERS, RUIN_MARKERS } from '../data/lore';
import { Volume2, VolumeX, Maximize2, Minimize2, Monitor, Gauge, Gamepad2, Swords } from 'lucide-react';

export interface GameScreenHandle {
  warp: (zoneId: string) => void;
  milestone: (step: string) => void;
  focusInput: () => void;
  newGame: () => void;
}

interface GameScreenProps {
  onOpenSourceVault?: () => void;
}

export const GameScreen = forwardRef<GameScreenHandle, GameScreenProps>(function GameScreen({ onOpenSourceVault }, ref) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const stageBoxRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const inputRef = useRef<InputManager | null>(null);

  const [ready, setReady] = useState(false);
  const [crt, setCrt] = useState(true);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedWarp, setSelectedWarp] = useState('town:alderhelm');
  const [activeMode, setActiveMode] = useState<string>('boot');

  useEffect(() => {
    const input = new InputManager();
    inputRef.current = input;
    let engine: GameEngine | null = null;
    let cancelled = false;

    if (glRef.current && hudRef.current) {
      engine = new GameEngine(glRef.current, hudRef.current, input);
      engineRef.current = engine;
      input.onFirstInteract = () => audio.init();
      engine.onOpenSource = () => onOpenSourceVault?.();
      engine
        .init()
        .then(() => {
          if (cancelled) return;
          setReady(true);
          // Poll mode label for tiny UI readouts
        })
        .catch((err) => {
          console.error(err);
          setLoadError(err?.message || 'Failed to initialise PS1 engine');
        });
    }

    // Watch game visibility to avoid hijacking Space/arrows when scrolled far away
    let observer: IntersectionObserver | null = null;
    if (wrapRef.current) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            input.captureKeys = e.isIntersecting && e.intersectionRatio >= 0.32;
          }
        },
        { threshold: [0, 0.15, 0.32, 0.6] },
      );
      observer.observe(wrapRef.current);
    }

    const modePoll = window.setInterval(() => {
      if (engineRef.current) setActiveMode(engineRef.current.mode);
    }, 400);

    const onFsChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFsChange);

    return () => {
      cancelled = true;
      clearInterval(modePoll);
      document.removeEventListener('fullscreenchange', onFsChange);
      observer?.disconnect();
      engine?.dispose();
      engineRef.current = null;
      inputRef.current = null;
    };
    // Mount game engine once per mount; parent re-renders never reset the game.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const focusGame = useCallback(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    audio.init();
    if (inputRef.current) {
      inputRef.current.captureKeys = true;
      inputRef.current.hasInteracted = true;
    }
  }, []);

  useImperativeHandle(ref, () => ({
    warp(zoneId: string) {
      focusGame();
      engineRef.current?.warpToZone(zoneId);
      wrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    milestone(step: string) {
      focusGame();
      engineRef.current?.runMilestoneDemo(step);
      wrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    focusInput() {
      focusGame();
    },
    newGame() {
      focusGame();
      engineRef.current?.startNewGame(0);
      wrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
  }));

  // Hold button helper for virtual gamepad
  const holdProps = (act: Action) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      focusGame();
      inputRef.current?.pressVirtual(act, true);
    },
    onPointerUp: (e: React.PointerEvent) => {
      e.preventDefault();
      inputRef.current?.pressVirtual(act, false);
    },
    onPointerCancel: () => inputRef.current?.pressVirtual(act, false),
    onLostPointerCapture: () => inputRef.current?.pressVirtual(act, false),
  });

  const tap = (act: Action) => (e: React.MouseEvent) => {
    e.preventDefault();
    focusGame();
    inputRef.current?.tapVirtual(act);
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) await wrapRef.current?.requestFullscreen();
      else await document.exitFullscreen();
    } catch {
      // Ignore if iframe disallows fullscreen
    }
  };

  return (
    <div
      ref={wrapRef}
      className={`mx-auto w-full ${fullscreen ? 'fixed inset-0 z-50 flex h-screen flex-col bg-black p-4' : ''}`}
    >
      <div className="console-bezel rounded-2xl p-3 sm:p-4">
        {/* Top bezel chrome */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1 font-mono-code text-[10px] tracking-widest text-[#8e887a] sm:text-[11px]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-[#c7a55c]">
              <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
              POWER
            </span>
            <span className="hidden text-[#67636b] sm:inline">PSX · HOME-BREW NTSC</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[#b9b09c]">320×240 · 15-BIT VRAM</span>
            <span className="rounded bg-[#252936] px-1.5 py-0.5 text-[9px] text-emerald-300">{activeMode.toUpperCase()}</span>
          </div>
        </div>

        {/* 4:3 PS1 Screen */}
        <div
          ref={stageBoxRef}
          className={`relative mx-auto aspect-[4/3] w-full overflow-hidden rounded-md bg-[#0b0d13] ring-1 ring-black ${fullscreen ? 'max-w-[calc((100vh-190px)*4/3)]' : 'max-w-[920px]'}`}
          onClick={focusGame}
        >
          <canvas ref={glRef} width={320} height={240} className="pixelated absolute inset-0 h-full w-full" />
          <canvas
            ref={hudRef}
            width={320}
            height={240}
            className="pixelated absolute inset-0 h-full w-full"
            onPointerDown={(e) => {
              focusGame();
              if (e.button === 2) inputRef.current?.pressVirtual('triangle', true);
              else if (e.button === 0 && engineRef.current?.mode === 'playing') inputRef.current?.pressVirtual('square', true);
            }}
            onPointerUp={(e) => {
              if (e.button === 2) inputRef.current?.pressVirtual('triangle', false);
            }}
            onContextMenu={(e) => e.preventDefault()}
          />
          {crt && <div className="crt-overlay absolute inset-0" />}

          {!ready && !loadError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0a0c12] font-mono-code text-xs text-[#c7a55c]">
              <div className="mb-4 h-8 w-8 rotate-45 border-2 border-[#c7a55c] bg-[#1b2030] shadow-[0_0_24px_rgba(199,165,92,0.5)]" />
              <p className="tracking-widest">LOADING 4-BIT VRAM ATLASES...</p>
            </div>
          )}
          {loadError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#140a0c] p-6 text-center font-mono-code text-xs text-red-200">
              <p className="mb-2 font-bold">ENGINE ERROR</p>
              <p>{loadError}</p>
            </div>
          )}
        </div>

        {/* Controls toolbar */}
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs">
          <button onClick={() => { focusGame(); audio.init(); }} className="btn-gold inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold">
            <Swords className="h-3.5 w-3.5" /> Focus Game & Play
          </button>
          <button
            onClick={() => { focusGame(); engineRef.current?.startNewGame(0); }}
            className="btn-ghost-gold rounded-md px-3 py-1.5 font-medium"
          >
            New Chronicle
          </button>
          <button onClick={() => { setCrt((v) => !v); }} className="btn-ghost-gold inline-flex items-center gap-1.5 rounded-md px-3 py-1.5">
            <Monitor className="h-3.5 w-3.5" /> CRT {crt ? 'ON' : 'OFF'}
          </button>
          <button onClick={() => { focusGame(); inputRef.current?.tapVirtual('prof'); }} className="btn-ghost-gold inline-flex items-center gap-1.5 rounded-md px-3 py-1.5">
            <Gauge className="h-3.5 w-3.5" /> Profiler
          </button>
          <button
            onClick={() => { audio.init(); setMuted(audio.toggleMute()); }}
            className="btn-ghost-gold inline-flex items-center gap-1.5 rounded-md px-3 py-1.5"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />} {muted ? 'Unmute' : 'Mute'}
          </button>
          <button onClick={toggleFullscreen} className="btn-ghost-gold inline-flex items-center gap-1.5 rounded-md px-3 py-1.5">
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />} {fullscreen ? 'Exit Full' : 'Fullscreen'}
          </button>
        </div>

        {/* On-screen DualShock bar (works by click, touch or holding) */}
        <div className="mt-3 rounded-xl bg-[#101219] px-2 py-2.5 ring-1 ring-[#2a2d3c] select-none touch-none">
          <div className="mb-1.5 flex items-center justify-between px-1 font-mono-code text-[9px] uppercase tracking-wider text-[#7d7886]">
            <span className="inline-flex items-center gap-1"><Gamepad2 className="h-3 w-3" /> DualShock Simulator — hold D-Pad or buttons with mouse / touch</span>
            <span className="hidden md:inline">Keyboard active while PS screen is on screen</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 sm:flex-nowrap">
            {/* D-Pad */}
            <div className="flex flex-col items-center gap-1">
              <div className="grid grid-cols-3 gap-1" style={{ width: 108 }}>
                <div />
                <button {...holdProps('up')} title="Move up / forward (W / ↑)" className="h-8 rounded bg-[#272a37] text-[#d8cfb8] ring-1 ring-[#44485e] active:bg-[#c7a55c] active:text-black">▲</button>
                <div />
                <button {...holdProps('left')} title="Strafe / menu left (A / ←)" className="h-8 rounded bg-[#272a37] text-[#d8cfb8] ring-1 ring-[#44485e] active:bg-[#c7a55c] active:text-black">◀</button>
                <div className="flex items-center justify-center text-[9px] font-mono-code text-[#5f5a52]">D-PAD</div>
                <button {...holdProps('right')} title="Strafe / menu right (D / →)" className="h-8 rounded bg-[#272a37] text-[#d8cfb8] ring-1 ring-[#44485e] active:bg-[#c7a55c] active:text-black">▶</button>
                <div />
                <button {...holdProps('down')} title="Move down / back (S / ↓)" className="h-8 rounded bg-[#272a37] text-[#d8cfb8] ring-1 ring-[#44485e] active:bg-[#c7a55c] active:text-black">▼</button>
                <div />
              </div>
            </div>

            {/* Shoulder & system pills */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <div className="flex flex-col items-center gap-1">
                <button onClick={tap('l1')} className="w-16 rounded bg-[#232634] px-2 py-1 font-mono-code text-[10px] text-[#d9d0b8] ring-1 ring-[#3c4054] active:bg-[#c7a55c] active:text-black" title="Lock-on target (Tab / L)">L1 · Lock</button>
                <button onClick={tap('r1')} className="w-16 rounded bg-[#232634] px-2 py-1 font-mono-code text-[10px] text-[#d9d0b8] ring-1 ring-[#3c4054] active:bg-[#c7a55c] active:text-black" title="Cast spell (F)">R1 · Spell</button>
              </div>
              <div className="flex flex-col items-center gap-1">
                <button onClick={tap('prof')} className="w-16 rounded bg-[#232634] px-2 py-1 font-mono-code text-[10px] text-[#a9a29a] ring-1 ring-[#3c4054] active:bg-[#c7a55c] active:text-black" title="SELECT — toggle CPU scanline profiler (P)">SELECT</button>
                <button onClick={tap('start')} className="w-16 rounded bg-[#232634] px-2 py-1 font-mono-code text-[10px] text-[#e5d5a8] ring-1 ring-[#5c5238] active:bg-[#c7a55c] active:text-black" title="START — open pause / equipment menu (Esc)">START</button>
              </div>
              <div className="flex flex-col items-center gap-1">
                <button onClick={tap('map')} className="w-16 rounded bg-[#232634] px-2 py-1 font-mono-code text-[10px] text-[#e5d5a8] ring-1 ring-[#5c5238] active:bg-[#c7a55c] active:text-black" title="Realm Map & Fast Travel (M)">MAP (M)</button>
                <button onClick={tap('flask')} className="w-16 rounded bg-[#3a1f24] px-2 py-1 font-mono-code text-[10px] text-[#ffb8b8] ring-1 ring-[#6b3338] active:bg-[#c7a55c] active:text-black" title="Drink Veil Draught healing flask (R)">FLASK (R)</button>
              </div>
            </div>

            {/* Face buttons diamond */}
            <div className="grid grid-cols-3 gap-1" style={{ width: 126 }} onPointerUp={() => inputRef.current?.pressVirtual('triangle', false)}>
              <div />
              <button {...holdProps('triangle')} title="Triangle — hold to Guard (K)" className="flex h-9 flex-col items-center justify-center rounded bg-[#20352a] text-[#9ef0c4] ring-1 ring-[#3c6e53] active:bg-[#9ef0c4] active:text-black">
                <span className="text-sm leading-3">△</span><span className="font-mono-code text-[8px]">K</span>
              </button>
              <div />
              <button {...holdProps('square')} title="Square — Sword combo (J)" className="flex h-9 flex-col items-center justify-center rounded bg-[#362235] text-[#ffb7ea] ring-1 ring-[#6e4368] active:bg-[#ffb7ea] active:text-black">
                <span className="text-sm leading-3">□</span><span className="font-mono-code text-[8px]">J</span>
              </button>
              <div />
              <button {...holdProps('circle')} title="Circle — Dodge roll (Space)" className="flex h-9 flex-col items-center justify-center rounded bg-[#3a2124] text-[#ff9a9a] ring-1 ring-[#733b3b] active:bg-[#ff9a9a] active:text-black">
                <span className="text-sm leading-3">○</span><span className="font-mono-code text-[8px]">SPACE</span>
              </button>
              <div />
              <button {...holdProps('cross')} title="Cross — Interact / Talk / Confirm (E)" className="flex h-9 flex-col items-center justify-center rounded bg-[#1e2d45] text-[#9ec8ff] ring-1 ring-[#395c8e] active:bg-[#9ec8ff] active:text-black">
                <span className="text-sm leading-3">✕</span><span className="font-mono-code text-[8px]">E</span>
              </button>
              <div />
            </div>
          </div>
        </div>
      </div>

      {/* PSn00b Debug Warp strip */}
      <div className="mt-3 rounded-xl border border-[#2b2f40] bg-[#11131b]/90 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono-code text-[10px] uppercase tracking-widest text-[#c7a55c]">PS1 Debug Warp:</span>
          {[
            ['Alderhelm', 'town:alderhelm'],
            ['King\'s Road', 'overworld'],
            ['Hearthcross', 'town:hearthcross'],
            ['Embervein Cave', 'dungeon:embervein-deep-seal'],
            ['Velmora Boss', 'boss-4.3'],
          ].map(([label, id]) => (
            <button
              key={id}
              onClick={() => {
                if (id === 'boss-4.3') engineRef.current?.runMilestoneDemo('4.3');
                else engineRef.current?.warpToZone(id);
                focusGame();
                wrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
              className={`rounded border px-2 py-1 text-[11px] transition ${id === 'boss-4.3' ? 'border-[#8e2b2b]/70 bg-[#8e2b2b]/20 text-[#ffc2b8] hover:bg-[#8e2b2b]/35' : 'border-[#3b4054] bg-[#1a1e2b] text-[#d8cfb8] hover:border-[#c7a55c]/60'}`}
            >
              {label}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-1.5">
            <select
              value={selectedWarp}
              onChange={(e) => setSelectedWarp(e.target.value)}
              className="max-w-[190px] rounded border border-[#3b4054] bg-[#161924] px-2 py-1 text-[11px] text-[#d8cfb8] focus:border-[#c7a55c] focus:outline-none"
            >
              <optgroup label="15 Living Settlements (Step 3.1)">
                {TOWN_MARKERS.map((m) => (
                  <option key={m.zoneId} value={m.zoneId}>{m.name}</option>
                ))}
              </optgroup>
              <optgroup label="7 Canonical Ruins & Dungeons (Step 4.1)">
                {RUIN_MARKERS.map((m) => (
                  <option key={m.zoneId} value={m.zoneId}>{'☠'.repeat(m.threat)} {m.name}</option>
                ))}
              </optgroup>
              <optgroup label="Overworld">
                <option value="overworld">The Alderich Overworld</option>
              </optgroup>
            </select>
            <button
              onClick={() => { focusGame(); engineRef.current?.warpToZone(selectedWarp); }}
              className="btn-ghost-gold rounded px-2.5 py-1 text-[11px] font-semibold"
            >
              Warp ▶
            </button>
          </div>
        </div>
      </div>
      {/* Small reminder of total canonical content */}
      <div className="sr-only">{ALL_MARKERS.length} canonical markers</div>
    </div>
  );
});
