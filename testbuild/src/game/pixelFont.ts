// Crisp 5x7 bitmap font for native 320x240 PS1 HUD rendering, plus PlayStation
// button badges drawn with geometry (no anti-aliasing blur).

const GLYPHS: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  ';': ['00000', '01100', '00000', '00000', '01100', '00100', '01000'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '\'': ['00100', '00100', '01000', '00000', '00000', '00000', '00000'],
  '"': ['01010', '01010', '00000', '00000', '00000', '00000', '00000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
};

const REPLACEMENTS: Record<string, string> = {
  '—': '-', '–': '-', '·': '.', '•': '.', '…': '...', '’': "'", '‘': "'", '“': '"', '”': '"',
};

export function normalizeText(s: string): string {
  let out = s;
  for (const [k, v] of Object.entries(REPLACEMENTS)) {
    out = out.split(k).join(v);
  }
  // Strip diacritics if any and uppercase for clean bitmap glyphs.
  return out.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
}

export function measureText(str: string, scale = 1): number {
  const s = normalizeText(str);
  return Math.max(0, s.length * 6 - 1) * scale;
}

export function drawText(
  ctx: CanvasRenderingContext2D,
  str: string,
  x: number,
  y: number,
  color = '#e8e2d0',
  scale = 1,
  align: 'left' | 'center' | 'right' = 'left',
  shadow = true,
) {
  const s = normalizeText(str);
  const w = measureText(s, scale);
  let sx = Math.round(x);
  if (align === 'center') sx = Math.round(x - w / 2);
  if (align === 'right') sx = Math.round(x - w);
  const sy = Math.round(y);
  ctx.imageSmoothingEnabled = false;
  const renderPass = (ox: number, oy: number, col: string) => {
    ctx.fillStyle = col;
    let cx = sx + ox;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const g = GLYPHS[ch] || GLYPHS[' '];
      for (let r = 0; r < 7; r++) {
        const row = g[r];
        for (let c = 0; c < 5; c++) {
          if (row[c] === '1') ctx.fillRect(cx + c * scale, sy + oy + r * scale, scale, scale);
        }
      }
      cx += 6 * scale;
    }
  };
  if (shadow) {
    renderPass(scale, scale, 'rgba(5,6,10,0.88)');
  }
  renderPass(0, 0, color);
}

export function wrapText(str: string, maxChars: number): string[] {
  const clean = normalizeText(str).replace(/\s+/g, ' ').trim();
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur.length) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
    // Very long single word: hard-break it
    while (cur.length > maxChars) {
      lines.push(cur.slice(0, maxChars));
      cur = cur.slice(maxChars);
    }
  }
  if (cur.length) lines.push(cur);
  return lines;
}

export function gothicPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha = 0.88,
  accent = '#9c8450',
) {
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  ctx.fillStyle = `rgba(12, 14, 22, ${alpha})`;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = 'rgba(0,0,0,0.8)';
  ctx.fillRect(x + 2, y + h, w, 2);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.strokeStyle = 'rgba(92, 80, 52, 0.55)';
  ctx.strokeRect(x + 2.5, y + 2.5, w - 5, h - 5);
  // Corner studs
  ctx.fillStyle = accent;
  ctx.fillRect(x - 1, y - 1, 3, 3);
  ctx.fillRect(x + w - 2, y - 1, 3, 3);
  ctx.fillRect(x - 1, y + h - 2, 3, 3);
  ctx.fillRect(x + w - 2, y + h - 2, 3, 3);
}

export type PadButton = 'cross' | 'circle' | 'square' | 'triangle';

export function drawPadButton(
  ctx: CanvasRenderingContext2D,
  kind: PadButton,
  cx: number,
  cy: number,
  r = 5,
) {
  cx = Math.round(cx); cy = Math.round(cy);
  ctx.fillStyle = 'rgba(16, 18, 28, 0.92)';
  ctx.beginPath();
  ctx.arc(cx, cy, r + 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 1;
  if (kind === 'cross') {
    ctx.strokeStyle = '#8fc4ff';
    ctx.beginPath();
    ctx.moveTo(cx - r + 1, cy - r + 1); ctx.lineTo(cx + r - 1, cy + r - 1);
    ctx.moveTo(cx + r - 1, cy - r + 1); ctx.lineTo(cx - r + 1, cy + r - 1);
    ctx.stroke();
  } else if (kind === 'circle') {
    ctx.strokeStyle = '#ff8e8e';
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1.4, 0, Math.PI * 2);
    ctx.stroke();
  } else if (kind === 'square') {
    ctx.strokeStyle = '#ffb7ea';
    const s = r - 2;
    ctx.strokeRect(cx - s, cy - s, s * 2, s * 2);
  } else {
    ctx.strokeStyle = '#9ef0c4';
    ctx.beginPath();
    ctx.moveTo(cx, cy - r + 1);
    ctx.lineTo(cx + r - 1, cy + r - 2);
    ctx.lineTo(cx - r + 1, cy + r - 2);
    ctx.closePath();
    ctx.stroke();
  }
}

export function drawSkull(ctx: CanvasRenderingContext2D, x: number, y: number, color = '#e4dcc8') {
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y, 3, 1);
  ctx.fillRect(x, y + 1, 5, 3);
  ctx.fillRect(x + 1, y + 4, 3, 2);
  ctx.fillStyle = '#15141c';
  ctx.fillRect(x + 1, y + 2, 1, 1);
  ctx.fillRect(x + 3, y + 2, 1, 1);
}
