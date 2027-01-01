# AGENTS.md — Alderich PSX Engine Rules

## Target Hardware & Emulator
- **Target Hardware:** Sony PlayStation 1 (MIPS R3000A @ 33.8688 MHz, NO FPU, NO hardware integer divider, 4KB I-Cache, 1KB D-Cache, 2MB RAM, 1MB VRAM).
- **Primary Test Emulator:** PCSX-Redux (OpenBIOS, NTSC 60 Hz).
- **SDK:** PSn00bSDK (C11). NEVER include Sony Psy-Q headers (`libgte.h`, `libgpu.h`, `libgs.h`, `libetc.h`).

## Anti-Laziness & Engineering Standards (Mandatory for All Agents)
1. **Measure, Never Guess:** Every performance PR MUST include an on-screen hardware timer/profiler readout (using PS1 Root Counter 1 / HBlank counter `GetRCnt(RCntCNT1)`) showing **CPU scanlines used per frame** (budget: `< 220` scanlines out of 262 NTSC scanlines for locked 60 FPS).
2. **Zero Software Division (`/`, `%`) in Hot Loops:** The MIPS R3000A takes ~36 cycles per software division. Never divide inside per-vertex, per-triangle, per-tile, or per-particle loops. Use bit-shifts (`>>`), reciprocal lookup tables, or GTE hardware instructions.
3. **Batch Geometry — Never 1 Draw Call Per Box/Tile:**
   - Do NOT call `draw_mesh()` hundreds of times per frame for static grids, walls, or foliage.
   - Use **shared vertex grids** (transforming shared vertices once via `gte_rtpt` and emitting `POLY_FT4` / `POLY_F4` quads instead of splitting quads into two `POLY_FT3` triangles).
   - Static world geometry (walls, battlements, pillars) must have pre-baked world-space `SVECTOR` vertex arrays so the CPU never recomputes `mat_from_euler` or vertex positions every frame.
4. **Keep Hot Functions Small & Inline-Friendly:**
   - Do not wrap tiny 3-line GTE operations in deep nested helper call chains (`draw_box -> draw_prism -> draw_prism_at -> draw_mesh -> emit_projected_triangle -> emit_triangle`).
   - Avoid `memset` on small structs inside per-frame loops.
5. **Strict Memory & Type Discipline:**
   - ZERO `float` or `double` anywhere in `src/`.
   - ZERO `malloc`/`calloc`/`free` after `render_init()`.
   - Every PR must be self-contained, leave zero TODO stubs, and pass `cmake` + `mkpsxiso` in `.github/workflows/build.yml`.

## Hard Technical Constraints
1. **NO Floating-Point Math in Game Loop:** The PS1 has no FPU. Software `float` and `double` emulation will tank frame rates. Use PSn00bSDK fixed-point types (`FIXED`, `VECTOR`, `SVECTOR`, `MATRIX`) with `1.19.12` (`ONE = 4096`) format and GTE inline macros (`gte_ldv0`, `gte_rtps`, `gte_rtpt`, etc.).
2. **No Dynamic Heap Allocation (`malloc`/`new`) During Gameplay:** Allocate all entity pools, ordering tables, and packet buffers statically or at boot to prevent memory fragmentation inside 2MB RAM.
3. **NTSC 320x240 Double-Buffered Resolution:** Initialize standard 320x240 framebuffer pairs with a 16-bit or 24-bit Ordering Table (`OT`) for back-to-front painter's algorithm depth sorting.
4. **Build Outputs:** Every build MUST produce both `alderich.exe` (PS-EXE for instant loading in PCSX-Redux) and `alderich.bin` + `alderich.cue` (via `mkpsxiso`).

## World & Lore Integration (`Aquaslopper/Alderich`)
- Canonical world data comes from `https://github.com/Aquaslopper/Alderich` (`data/*.json`).
- Never hardcode large lore strings in `.c` files if they belong in `data/`. Use `tools/json_to_c.py` to compile JSON data into compact C structs or CD-ROM binary blobs.
- Keep the dark, atmospheric tone of Alderich: low-poly stone architecture, distance fog/depth cueing (the Grey Wind), and heavy, deliberate Souls-like stamina combat.

## Verification Checklist Before Completing Any PR
- `cmake` configures and compiles with zero errors using the PSn00bSDK toolchain.
- `mkpsxiso` packs `iso.xml` into `alderich.bin` and `alderich.cue` cleanly.
- No Psy-Q headers or `float` variables exist in `src/`.

## Agent Sandbox Execution Rules
- **DO NOT run `npm`, `pip install psn00bsdk`, `cmake`, or `make` inside the agent's local sandbox.** The agent environment is for code generation only and does not have the MIPS PS1 cross-compiler installed.
- All compilation happens exclusively inside `.github/workflows/build.yml` on a GitHub-hosted `ubuntu-latest` runner. The workflow downloads the official, pinned PSn00bSDK release zip (`PSn00bSDK-0.24-Linux.zip` from tag `v0.24` of `Lameguy64/PSn00bSDK`, which bundles the `mipsel-none-elf` toolchain, `mkpsxiso` and the CMake `sdk.cmake` toolchain file), then builds with CMake + Ninja. There is no Docker container. When bumping the SDK, change the tag and asset name together in `build.yml`.
