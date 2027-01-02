import { useMemo, useState } from 'react';
import {
  SOURCE_ENTRIES, SourceEntry,
  getSrcOnlyEntries, getOriginalPsxSrcEntries,
  downloadFullSourceZip, downloadOriginalPsxCSrcZip, buildCombinedSrcText, triggerTextDownload,
} from '../source/sourceBundle';
import { Download, FileText, Copy, Check, FolderArchive, Search, FileCode2, Terminal } from 'lucide-react';

export function SourceVault() {
  const [group, setGroup] = useState<'game' | 'psx' | 'repo'>('game');
  const [query, setQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState<string>(() => {
    const e = getSrcOnlyEntries().find((x) => x.path === 'src/game/engine.ts') || getSrcOnlyEntries()[0];
    return e?.path || '';
  });
  const [copied, setCopied] = useState(false);
  const [dlBusy, setDlBusy] = useState(false);
  const [dlStatus, setDlStatus] = useState('');
  const [doneZip, setDoneZip] = useState(false);

  const gameSrc = useMemo(() => getSrcOnlyEntries(), []);
  const psxSrc = useMemo(() => getOriginalPsxSrcEntries(), []);
  const repoExtras = useMemo(() => SOURCE_ENTRIES.filter((e) => e.group === 'repo'), []);

  const pool: SourceEntry[] = group === 'game' ? gameSrc : group === 'psx' ? psxSrc : repoExtras;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter((e) => e.path.toLowerCase().includes(q));
  }, [pool, query]);

  const current: SourceEntry =
    pool.find((e) => e.path === selectedPath) ||
    filtered[0] ||
    pool[0];

  const lineCount = current ? current.content.split('\n').length : 0;

  const handleFullZip = async () => {
    if (dlBusy) return;
    setDlBusy(true);
    setDoneZip(false);
    try {
      await downloadFullSourceZip((msg) => setDlStatus(msg));
      setDoneZip(true);
      setDlStatus('Saved Alderich-The-Grey-Wind-Full-Source.zip');
    } catch (err) {
      console.error(err);
      setDlStatus('ZIP build failed in this browser — try the instant .txt download.');
    } finally {
      setDlBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.content);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = current.content;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const switchGroup = (g: 'game' | 'psx' | 'repo') => {
    setGroup(g);
    const list = g === 'game' ? gameSrc : g === 'psx' ? psxSrc : repoExtras;
    if (list.length) setSelectedPath(list[0].path);
  };

  return (
    <section id="source" className="scroll-mt-24 py-16 sm:py-20">
      <div className="mb-8 flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="font-mono-code text-xs uppercase tracking-[0.25em] text-[#c7a55c]">Source Vault · Text Bundles</p>
          <h2 className="font-title mt-2 text-3xl font-bold text-[#e8dfca] sm:text-4xl">Take the code with you.</h2>
          <p className="mt-3 max-w-3xl text-lg text-[#b3ab99]">
            Every download below includes the <code className="font-mono-code text-[#e8c87a]">src</code> files as plain UTF-8 text — both the finished game you just played and the original PS1 C project from GitHub.
          </p>
        </div>
      </div>

      {/* Three download cards */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* Card 1: Full source ZIP */}
        <div className="stone-panel relative flex flex-col rounded-xl p-6 ring-1 ring-[#c7a55c]/40">
          <div className="mb-3 flex items-center gap-2 text-[#c7a55c]">
            <FolderArchive className="h-5 w-5" />
            <span className="font-mono-code text-xs uppercase tracking-widest">Complete Project + All src Text</span>
          </div>
          <h3 className="font-title text-xl font-bold text-[#f0e7d2]">Full Source Bundle (.zip)</h3>
          <p className="mt-2 flex-1 text-base leading-relaxed text-[#b8b09f]">
            Ready to run with <code className="font-mono-code text-xs text-[#e8c87a]">npm install && npm run dev</code>. Contains every <code className="font-mono-code text-xs">src/</code> file as text, <code className="font-mono-code text-xs">src-as-text/</code> with explicit <code className="font-mono-code text-xs">.txt</code> files, <code className="font-mono-code text-xs">ALDERICH_SRC_FILES.txt</code>, plus the full original PS1 C repo.
          </p>
          <ul className="mt-3 space-y-1 font-mono-code text-[11px] text-[#9e9582]">
            <li>• {gameSrc.length} finished game files in <span className="text-[#d8cfb8]">src/</span></li>
            <li>• Same {gameSrc.length} files in <span className="text-[#d8cfb8]">src-as-text/*.txt</span></li>
            <li>• {psxSrc.length} PS1 C files in <span className="text-[#d8cfb8]">original-psx/src/</span></li>
            <li>• Sprite PNGs + PSX atlases + README</li>
          </ul>
          <button
            onClick={handleFullZip}
            disabled={dlBusy}
            className="btn-gold mt-5 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-semibold disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            {dlBusy ? 'Building ZIP...' : doneZip ? 'Download Again (.zip)' : 'Download Full Source (.zip)'}
          </button>
          {dlStatus && <p className="mt-2 text-center font-mono-code text-[10px] text-[#cbb678]">{dlStatus}</p>}
        </div>

        {/* Card 2: Single .txt file */}
        <div className="stone-panel flex flex-col rounded-xl p-6">
          <div className="mb-3 flex items-center gap-2 text-[#8fc4ff]">
            <FileText className="h-5 w-5" />
            <span className="font-mono-code text-xs uppercase tracking-widest">One Plain Text File</span>
          </div>
          <h3 className="font-title text-xl font-bold text-[#f0e7d2]">All src Files as Text (.txt)</h3>
          <p className="mt-2 flex-1 text-base leading-relaxed text-[#b8b09f]">
            Instant download — one human-readable <code className="font-mono-code text-xs text-[#8fc4ff]">ALDERICH_SRC_FILES.txt</code> containing all <strong>{gameSrc.length + psxSrc.length}</strong> source files concatenated with clear file-path banners. No unzip needed; easy to read or paste to an agent.
          </p>
          <ul className="mt-3 space-y-1 font-mono-code text-[11px] text-[#9e9582]">
            <li>• Part 1: {gameSrc.length} game src/ files</li>
            <li>• Part 2: {psxSrc.length} PS1 C src/ files (main.c, game.c...)</li>
            <li>• Plain UTF-8 · UTF-safe text</li>
          </ul>
          <button
            onClick={() => triggerTextDownload('ALDERICH_SRC_FILES.txt', buildCombinedSrcText())}
            className="btn-ghost-gold mt-5 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-semibold"
          >
            <FileText className="h-4 w-4" /> Download src (.txt)
          </button>
        </div>

        {/* Card 3: Original PS1 C src only */}
        <div className="stone-panel flex flex-col rounded-xl p-6">
          <div className="mb-3 flex items-center gap-2 text-[#c17b72]">
            <Terminal className="h-5 w-5" />
            <span className="font-mono-code text-xs uppercase tracking-widest">Original MIPS C Source</span>
          </div>
          <h3 className="font-title text-xl font-bold text-[#f0e7d2]">Original PS1 C src/ (.zip)</h3>
          <p className="mt-2 flex-1 text-base leading-relaxed text-[#b8b09f]">
            Just the repository&apos;s C sources (<code className="font-mono-code text-xs">main.c</code>, <code className="font-mono-code text-xs">game.c</code>, <code className="font-mono-code text-xs">render.c</code>, <code className="font-mono-code text-xs">overworld.c</code>, headers &amp; generated VRAM tables) as text, plus <code className="font-mono-code text-xs">.txt</code> copies and <code className="font-mono-code text-xs">CMakeLists.txt</code>.
          </p>
          <ul className="mt-3 space-y-1 font-mono-code text-[11px] text-[#9e9582]">
            <li>• {psxSrc.length} files in src/ (PSn00bSDK C11)</li>
            <li>• Also duplicated in as-txt/*.txt</li>
            <li>• Fixed-point 1.19.12 math · NO float</li>
          </ul>
          <button
            onClick={downloadOriginalPsxCSrcZip}
            className="btn-ghost-gold mt-5 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-semibold"
          >
            <Terminal className="h-4 w-4" /> Download PSX C src
          </button>
        </div>
      </div>

      {/* Exact zip layout strip */}
      <div className="stone-panel mt-6 rounded-xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-title text-sm font-semibold tracking-wide text-[#e8dfca]">INSIDE THE FULL SOURCE ZIP</h4>
          <span className="font-mono-code text-[11px] text-[#9e9582]">All .ts / .tsx / .css / .c / .h files are readable UTF-8 text</span>
        </div>
        <div className="grid gap-x-8 gap-y-1 font-mono-code text-[11px] leading-5 text-[#b5ad9c] md:grid-cols-2">
          <div>
            <p className="text-[#e2c377]">├── src/ <span className="text-[#8d8576]">({gameSrc.length} text source files of this game)</span></p>
            <p>│   ├── App.tsx, main.tsx, index.css</p>
            <p>│   ├── game/ (engine.ts, hud.ts, world builders, sprites...)</p>
            <p>│   ├── assets/ps1/*.png (actual 4-bit CLUT sprite atlases)</p>
            <p>│   └── source/sourceBundle.ts, data/lore.ts...</p>
            <p className="text-[#e2c377]">├── src-as-text/src/**/*.txt <span className="text-[#8d8576]">(.txt copies of every src file)</span></p>
          </div>
          <div>
            <p className="text-[#e2c377]">├── ALDERICH_SRC_FILES.txt <span className="text-[#8d8576]">(single combined text file)</span></p>
            <p className="text-[#e2c377]">├── original-psx/ <span className="text-[#8d8576]">(complete original GitHub repo text)</span></p>
            <p>│   ├── src/*.c, src/*.h (PSX MIPS C source)</p>
            <p>│   ├── data/, data/upstream/*.json, tools/*.py</p>
            <p>│   ├── CMakeLists.txt, system.cnf, iso.xml, .github/</p>
            <p className="text-[#e2c377]">└── package.json, vite.config.ts, tsconfig.json, index.html</p>
          </div>
        </div>
      </div>

      {/* Live source browser */}
      <div className="mt-10">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-title text-lg font-semibold text-[#e8dfca]">Read or download any source file</h3>
          <div className="flex flex-wrap gap-2">
            {([
              ['game', `Finished src/ (${gameSrc.length})`],
              ['psx', `Original PS1 C src/ (${psxSrc.length})`],
              ['repo', `Repo lore & tools (${repoExtras.length})`],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => switchGroup(k)}
                className={`rounded-lg px-3 py-1.5 font-mono-code text-xs transition ${group === k ? 'bg-[#c7a55c] font-semibold text-[#16120a]' : 'border border-[#363b4c] bg-[#161924] text-[#c8bfae] hover:border-[#c7a55c]/60'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="stone-panel overflow-hidden rounded-xl">
          <div className="grid lg:grid-cols-[310px_1fr]">
            {/* File list */}
            <div className="border-b border-[#2c3040] bg-[#0e1017] lg:border-b-0 lg:border-r">
              <div className="p-2.5">
                <label className="flex items-center gap-2 rounded-lg bg-[#181b26] px-2.5 py-1.5 ring-1 ring-[#2e3345]">
                  <Search className="h-3.5 w-3.5 text-[#8f887a]" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter filenames..."
                    className="w-full bg-transparent font-mono-code text-xs text-[#e6dfc8] placeholder-[#6f6b64] focus:outline-none"
                  />
                </label>
              </div>
              <div className="max-h-[320px] overflow-y-auto px-2 pb-3 lg:max-h-[540px]">
                {filtered.map((f) => {
                  const name = f.path.split('/').pop();
                  const dir = f.path.split('/').slice(0, -1).join('/').replace(/^src\//, '').replace(/^original-psx\//, '');
                  const active = current?.path === f.path;
                  return (
                    <button
                      key={f.path}
                      onClick={() => setSelectedPath(f.path)}
                      className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono-code text-[11px] transition ${active ? 'bg-[#2b2a24] text-[#f0d996]' : 'text-[#bfb7a6] hover:bg-[#1a1d29]'}`}
                    >
                      <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${f.path.endsWith('.c') || f.path.endsWith('.h') ? 'text-[#d28279]' : 'text-[#8fc4ff]'}`} />
                      <span className="min-w-0 flex-1 truncate">
                        {name}
                        {dir && <span className="ml-1 text-[10px] text-[#6f6a62]">in {dir}</span>}
                      </span>
                    </button>
                  );
                })}
                {filtered.length === 0 && <p className="p-3 font-mono-code text-xs text-[#7f786e]">No files match &quot;{query}&quot;</p>}
              </div>
            </div>

            {/* Code viewer */}
            <div className="min-w-0 bg-[#0b0d13]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232736] px-4 py-2.5 font-mono-code text-xs">
                <div className="min-w-0">
                  <p className="truncate text-[#e8d49a]">{current?.path}</p>
                  <p className="text-[10px] text-[#7d786f]">{lineCount.toLocaleString()} lines · {(current?.size || 0).toLocaleString()} bytes · plain UTF-8 text</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1 rounded-md border border-[#3c4256] bg-[#1a1e2b] px-2.5 py-1 text-[11px] text-[#e5dccb] hover:border-[#c7a55c]"
                  >
                    {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                  {current && (
                    <button
                      onClick={() => triggerTextDownload(`${current.path.split('/').pop()}.txt`, current.content)}
                      className="inline-flex items-center gap-1 rounded-md bg-[#c7a55c] px-2.5 py-1 text-[11px] font-semibold text-[#16120a]"
                    >
                      <Download className="h-3.5 w-3.5" /> Download .txt
                    </button>
                  )}
                </div>
              </div>
              <pre className="font-mono-code max-h-[540px] min-h-[320px] overflow-auto p-4 text-[11.5px] leading-5 text-[#d4cdbd]">
                <code>{current?.content || ''}</code>
              </pre>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
