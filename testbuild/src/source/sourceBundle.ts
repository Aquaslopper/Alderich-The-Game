import { zipSync, strToU8 } from 'fflate';
import { ASSET_URLS } from '../game/ps1Renderer';

// ---------------------------------------------------------------------------
// Text bundles via Vite raw imports (embedded at build time so downloads work
// instantly and offline, even from a standalone single-file build).
// ---------------------------------------------------------------------------

const finishedSrcModules = import.meta.glob(['/src/**/*.ts', '/src/**/*.tsx', '/src/**/*.css'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const originalRepoTextModules = import.meta.glob([
  '/original-psx/src/**/*.c',
  '/original-psx/src/**/*.h',
  '/original-psx/data/**/*.json',
  '/original-psx/data/**/*.md',
  '/original-psx/tools/**/*.py',
  '/original-psx/*.md',
  '/original-psx/*.txt',
  '/original-psx/CMakeLists.txt',
  '/original-psx/iso.xml',
  '/original-psx/system.cnf',
  '/original-psx/.gitignore',
  '/original-psx/.github/**/*.yml',
], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

// Binary PNG atlases for the original PSX repo so tools/build_atlases.py works too.
const originalRepoAssetModules = import.meta.glob('/original-psx/assets/atlases/*.png', {
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface SourceEntry {
  path: string;            // display path (e.g., src/game/engine.ts or original-psx/src/game.c)
  zipPath: string;         // path inside the full source zip
  group: 'game' | 'psx' | 'repo';
  content: string;
  size: number;
}

const finishedPaths = Object.keys(finishedSrcModules).sort((a, b) => a.localeCompare(b));

export const SOURCE_ENTRIES: SourceEntry[] = [
  ...finishedPaths.map((p) => {
    const rel = p.replace(/^\//, ''); // 'src/...'
    const content = finishedSrcModules[p];
    return {
      path: rel,
      zipPath: rel,
      group: 'game' as const,
      content,
      size: content.length,
    };
  }),
  ...Object.keys(originalRepoTextModules)
    .map((p) => p.replace(/^\/original-psx\//, 'original-psx/'))
    .sort((a, b) => a.localeCompare(b))
    .map((rel) => {
      const p = '/' + rel;
      const content = originalRepoTextModules[p];
      const isPsxSrc = rel.startsWith('original-psx/src/');
      return {
        path: rel,
        zipPath: rel,
        group: isPsxSrc ? ('psx' as const) : ('repo' as const),
        content,
        size: content?.length || 0,
      };
    })
    .filter((e) => e.size > 0),
];

export function getSrcOnlyEntries(): SourceEntry[] {
  return SOURCE_ENTRIES.filter((e) => e.path.startsWith('src/'));
}

export function getOriginalPsxSrcEntries(): SourceEntry[] {
  return SOURCE_ENTRIES.filter((e) => e.path.startsWith('original-psx/src/'));
}

function banner(path: string): string {
  const line = '='.repeat(78);
  return `\n\n${line}\nFILE: ${path}\n${line}\n\n`;
}

/** Builds one human-readable plain-text file containing ALL src files (game + PS1 C src). */
export function buildCombinedSrcText(): string {
  const gameSrc = getSrcOnlyEntries();
  const psxSrc = getOriginalPsxSrcEntries();
  const total = gameSrc.length + psxSrc.length;
  let out =
    'ALDERICH — THE GREY WIND (Completed PSX Chronicle)\n' +
    'ALL SOURCE FILES (TEXT BUNDLE)\n' +
    'Generated from the in-browser playable game and Aquaslopper/Alderich-The-Game.\n' +
    `Contains ${total} source files (${gameSrc.length} finished game files in src/, and ${psxSrc.length} original PS1 C files in original-psx/src/).\n` +
    '\nHow this bundle is organised:\n' +
    '  PART 1: Finished browser PS1 game source files (src/*.ts, src/*.tsx, src/index.css)\n' +
    '  PART 2: Original PSX C source files from Aquaslopper/Alderich-The-Game (original-psx/src/*.c, *.h, src/generated/*.h)\n';
  out += '\n\n############################################################################\n# PART 1 — FINISHED GAME src/ SOURCE FILES (' + gameSrc.length + ' files)\n############################################################################';
  for (const e of gameSrc) {
    out += banner(e.path) + e.content.replace(/\s+$/, '') + '\n';
  }
  out += '\n\n############################################################################\n# PART 2 — ORIGINAL PSX C src/ SOURCE FILES (' + psxSrc.length + ' files)\n############################################################################';
  for (const e of psxSrc) {
    out += banner(e.path) + e.content.replace(/\s+$/, '') + '\n';
  }
  return out;
}

export function triggerTextDownload(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(filename, blob);
}

export function triggerBlobDownload(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 2000);
}

function downloadZip(files: Record<string, Uint8Array | string>, filename: string) {
  const input: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) {
    input[k] = typeof v === 'string' ? strToU8(v) : v;
  }
  const zipped = zipSync(input, { level: 6 });
  const buf = new Uint8Array(zipped);
  triggerBlobDownload(filename, new Blob([buf.buffer], { type: 'application/zip' }));
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function cleanPackageJson(): string {
  return JSON.stringify(
    {
      name: 'alderich-the-grey-wind-psx',
      private: true,
      version: '1.0.0',
      type: 'module',
      description: 'Alderich: The Grey Wind — completed PS1-style browser chronicle based on Aquaslopper/Alderich-The-Game',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview',
      },
      dependencies: {
        fflate: '^0.8.2',
        'lucide-react': '^0.468.0',
        react: '^19.0.0',
        'react-dom': '^19.0.0',
        three: '^0.180.0',
      },
      devDependencies: {
        '@tailwindcss/vite': '^4.1.0',
        '@types/node': '^22.10.0',
        '@types/react': '^19.0.0',
        '@types/react-dom': '^19.0.0',
        '@types/three': '^0.180.0',
        '@vitejs/plugin-react': '^5.0.0',
        tailwindcss: '^4.1.0',
        typescript: '^5.9.0',
        vite: '^7.0.0',
      },
    },
    null,
    2,
  ) + '\n';
}

function cleanViteConfig(): string {
  return `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
});
`;
}

function cleanTsconfig(): string {
  return JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2020',
        useDefineForClassFields: true,
        lib: ['ES2020', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        skipLibCheck: true,
        moduleResolution: 'bundler',
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        isolatedModules: true,
        noEmit: true,
        jsx: 'react-jsx',
        strict: true,
      },
      include: ['src'],
    },
    null,
    2,
  ) + '\n';
}

function cleanIndexHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Alderich: The Grey Wind — Completed PSX Chronicle</title>
  </head>
  <body style="background:#090a0e;margin:0">
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;
}

function buildReadme(): string {
  return `# ALDERICH: THE GREY WIND — Completed PSX Chronicle

Based on the repository https://github.com/Aquaslopper/Alderich-The-Game ("An attempt to build a PSX game").
The original repo stalled at Step 2.2 of WORK.md with a courtyard duel and an overworld heightmap.
This package contains:

1. **A complete, playable browser PS1 chronicle** finishing milestones **2.3, 3.1, 3.2, 4.1, 4.2, and 4.3**
   using the repo's actual 4-bit VRAM sprite atlases, 15-colour CLUTs, map coordinates, and canonical Year 412/413 lore.
2. **The original PSX C source code** from \`Aquaslopper/Alderich-The-Game\` in \`original-psx/\` (verbatim text in \`.c\` and \`.h\`).

---

## 1. Where the \`src\` files (text) are in this download

| Location | What it is |
| --- | --- |
| \`src/**/*.ts\`, \`src/**/*.tsx\`, \`src/index.css\` | Finished game's full TypeScript/React/Three.js source files (plain UTF-8 text). |
| \`src-as-text/**/*.txt\` | Every one of the finished game's \`src/\` files duplicated with an explicit **\`.txt\`** extension. |
| \`ALDERICH_SRC_FILES.txt\` | One large **plain-text file** concatenating all finished \`src/\` files AND all original PS1 C \`src/\` files. |
| \`original-psx/src/*.c\`, \`original-psx/src/*.h\` | The original repo's PS1 C source files (main.c, game.c, render.c, overworld.c, etc.) verbatim as text. |
| \`original-psx/src/generated/*.h\` | Original generated C header tables (CLUTs, VRAM pages, world atlas data) as text. |

---

## 2. Run the finished browser game locally

Requires Node.js 20+ (or 18.18+ with Vite 5/6 — Node 20 recommended).

\`\`\`bash
npm install
npm run dev
# or build static site into dist/:
npm run build
npm run preview
\`\`\`

Open the printed localhost URL. Controls:
- Move: WASD (Arrow Up/Down also move, Arrow Left/Right turn camera)
- Sword combo: J (Square) · Dodge roll: Space (Circle) · Guard: hold K (Triangle)
- Interact / Enter zone / Talk: E (Cross) · Cast spell: F (R1) · Lock-on: Tab or L (L1)
- Veil Draught flask: R · Realm map & fast travel: M · Pause / Equipment menu: Esc (Start)
- P: toggle Root-Counter scanline profiler readout (\`CPU: xxx/262\`).
- DualShock / standard gamepads work via the Gamepad API (Cross = 0, Circle = 1, Square = 2, Triangle = 3).

\`original-psx/\` is included inside this folder and imported directly by \`src/data/lore.ts\` and \`src/source/sourceBundle.ts\`
via Vite \`?raw\` / JSON imports, so \`npm run dev\` works out of the box with \`original-psx/\` alongside \`src/\` and \`package.json\`.

### Finished milestones (from original WORK.md)
- **Step 2.3 — Overworld Encounters & Seamless Zone Entry:** 15 settlements + 7 ruins as 3D landmarks at canonical coordinates with \`CROSS: ENTER <NAME>\` prompts, region fog, roaming enemies, Far Lantern way-shrines, canonical map with fast travel.
- **Step 3.1 — Village Architecture & Parametric Settlement Builder:** cottages with gable slate/thatch roofs, timber frames, lit windows, chimneys, market stalls, stone wells, banners, lantern posts, harbour ships, 43 Veil lamps at Lamp Shore, named notable landmarks from towns.json.
- **Step 3.2 — Dialogue, Lamp-Keeper Rest & Lore Scrolls:** classic 320x240 gothic dialogue window with portraits, named NPCs (Lamp-Keeper, Warden, Merchant, Smith, Priest/Innkeeper + Maren, Warden Cassa, Thane Borin Stonehand, High Matron Elira, Archmage Vell, Kerrin of the Quays), shops, tempering, blessings, Far Lantern rest + save + foe respawn.
- **Step 4.1 — Cave & Ruin Tileset / Subterranean Builder:** grid room/corridor generator with 7 dungeon themes driven by ruins.json, rock stalagmites, crypt arches, iron portcullis + lever puzzle, glowing rune altars with ruins.json prices/access lore, flickering torchlight and tight distance fog.
- **Step 4.2 — Enemy Variety, Loot Chests & Equipment Menu:** Hollow Sentinels, Skeletons (bone CLUT), Ash Wraiths (spectral CLUT), Corrupted Wardens (crimson CLUT), Grey Wights, low-poly 3D Wolves & Mournland Hounds; treasure chests granting canonical artifacts from artifacts.json (Sunblade, Tome of the First Circle, Rune of Aldur, Mournstone, etc.) with real gameplay passives, plus START equipment/grimoire/lore menu.
- **Step 4.3 — First Major Boss (Velmora):** custom 6-pose 15-colour CLUT sprite sheet for The Crowned Lich (built with the repo's own build_atlases.py quantizer from 6 new boss poses), shimmering Fog Gate, full-width bottom boss bar with ui_atlas flourish, 2-phase boss fight (greatsword cleaves, soul volleys, Grey Wind ring shockwaves, Ash Wraith summons), VANQUISHED banner, Iron Crown & Mournstone ending choice.

All PS1 textures in \`src/assets/ps1/\` are prebuilt from the repo's VRAM CLUT headers and custom boss sprite sheet.

---

## 3. Build the ORIGINAL real PS1 (MIPS) disc from \`original-psx/\`

The PS1 C project lives completely inside \`original-psx/\` with its CMakeLists.txt, system.cnf, iso.xml,
tools/, data/, assets/ and .github/workflows/build.yml.

You need **PSn00bSDK 0.24** (Linux archive \`PSn00bSDK-0.24-Linux.zip\` from Lameguy64/PSn00bSDK releases),
which bundles the \`mipsel-none-elf-gcc\` cross-compiler and \`mkpsxiso\` plus \`cmake\` and \`ninja\`:

\`\`\`bash
cd original-psx
export PATH="/opt/psn00bsdk/bin:$PATH"
cmake -S . -B build -G Ninja \\
  -DCMAKE_BUILD_TYPE=Release \\
  -DCMAKE_TOOLCHAIN_FILE="/opt/psn00bsdk/lib/libpsn00b/cmake/sdk.cmake"
cmake --build build
\`\`\`

This produces:
- \`build/alderich.exe\` (PS-EXE to run directly in PCSX-Redux)
- \`build/alderich.bin\` and \`build/alderich.cue\` (bootable PS1 disc image)

To build all data/atlases cleanly and run the exact GitHub Actions pipeline without hardware, you can simply
push \`original-psx/\` to a GitHub repository — \`.github/workflows/build.yml\` downloads PSn00bSDK v0.24,
regenerates and verifies the lore/world/atlas headers, builds alderich.exe/bin/cue and uploads \`alderich-psx-build\` as an artifact.
`;
}

/**
 * Complete source .zip containing:
 *  - src/ (all game source text files + src/assets/ps1/*.png so the game builds)
 *  - src-as-text/ (every game src file duplicated as .txt)
 *  - ALDERICH_SRC_FILES.txt (single combined plain-text bundle of ALL src files)
 *  - original-psx/ (the full original PSX C repository text + tools + data + master atlases)
 *  - package.json, vite.config.ts, tsconfig.json, index.html, README.md
 */
export async function downloadFullSourceZip(onProgress?: (msg: string) => void): Promise<void> {
  onProgress?.('Collecting src source files as text...');
  const files: Record<string, Uint8Array | string> = {};

  // Finished game src files as text in src/ and src-as-text/*.txt
  for (const e of getSrcOnlyEntries()) {
    files[e.zipPath] = e.content;
    files[`src-as-text/${e.path}.txt`] = e.content;
  }

  // Original repo text (src/*.c, src/*.h, tools/*.py, data/*.json, CMakeLists.txt, etc.)
  onProgress?.('Adding original PS1 C src/ files...');
  for (const e of SOURCE_ENTRIES) {
    if (e.group === 'game') continue;
    files[e.zipPath] = e.content;
  }
  // Also add original C src/*.c and src/*.h as .txt in original-psx-src-as-text/ for clarity
  for (const e of getOriginalPsxSrcEntries()) {
    files[`original-psx-src-as-text/${e.path}.txt`] = e.content;
  }

  // Combined all-in-one text file of every src file
  files['ALDERICH_SRC_FILES.txt'] = buildCombinedSrcText();

  // Build files for running the finished browser game locally
  files['package.json'] = cleanPackageJson();
  files['vite.config.ts'] = cleanViteConfig();
  files['tsconfig.json'] = cleanTsconfig();
  files['index.html'] = cleanIndexHtml();
  files['README.md'] = buildReadme();

  onProgress?.('Packing sprite textures...');
  for (const [key, url] of Object.entries(ASSET_URLS)) {
    files[`src/assets/ps1/${key}.png`] = await fetchBytes(url);
  }

  onProgress?.('Packing original PS1 master atlases...');
  for (const [p, url] of Object.entries(originalRepoAssetModules)) {
    const rel = p.replace(/^\/original-psx\//, 'original-psx/');
    files[rel] = await fetchBytes(url);
  }

  onProgress?.('Compressing ZIP...');
  // Also include the PS1 project's build workflow path explicitly if hidden-dir glob missed it:
  downloadZip(files, 'Alderich-The-Grey-Wind-Full-Source.zip');
  onProgress?.('');
}

/** Smaller zip of just the original PS1 C src/ files (plus CMakeLists & system.cnf & iso.xml so context is clear). */
export function downloadOriginalPsxCSrcZip() {
  const files: Record<string, string> = {};
  for (const e of getOriginalPsxSrcEntries()) {
    // Store inside src/ root so it's ready to drop into a PSn00bSDK project, and also original path documented in README
    const sub = e.path.replace(/^original-psx\//, '');
    files[sub] = e.content;
    files[`as-txt/${sub}.txt`] = e.content;
  }
  for (const e of SOURCE_ENTRIES) {
    if (['original-psx/CMakeLists.txt', 'original-psx/system.cnf', 'original-psx/iso.xml', 'original-psx/AGENTS.md', 'original-psx/work.md'].includes(e.path)) {
      files[e.path.replace(/^original-psx\//, '')] = e.content;
    }
  }
  files['README.md'] = '# Original PS1 C src/ from Aquaslopper/Alderich-The-Game\n\nAll `.c` and `.h` files from the repo\'s `src/` directory (plus `.txt` copies in `as-txt/`), plus `CMakeLists.txt`, `system.cnf`, and `iso.xml`.\nNote: `CMakeLists.txt` also compiles lore from `data/` and `data/upstream/` via the tools scripts — use `original-psx/` from the Full Source ZIP for a full clone of the repo.\n';
  downloadZip(files, 'Alderich-Original-PS1-C-src.zip');
}
