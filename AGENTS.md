# AGENTS.md — Alderich PSX Engine Rules

## Target Platform & Emulator
- **Target Hardware:** Sony PlayStation 1 (PSX / MIPS R3000A @ 33.8688 MHz, 2MB Main RAM, 1MB VRAM).
- **Primary Test Emulator:** PCSX-Redux (OpenBIOS, boots both `.ps-exe` and `.cue`/`.bin`).
- **SDK:** **PSn00bSDK** (Open-source PS1 SDK). NEVER include proprietary Sony Psy-Q headers (`libgte.h`, `libgpu.h`, `libgs.h`, `libetc.h`). Always use PSn00bSDK headers (`psxgte.h`, `psxgpu.h`, `psxetc.h`, `psxpad.h`, `psxcd.h`, `inline_c.h`).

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
