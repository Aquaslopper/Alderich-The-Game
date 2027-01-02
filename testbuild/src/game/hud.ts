import { HudModel } from './gameState';
import { drawText, measureText, wrapText, gothicPanel, drawPadButton, drawSkull, normalizeText } from './pixelFont';
import { UI_RECTS, HERO_FRAMES, BOSS_FRAMES } from './ps1Sprites';
import { SCREEN_W, SCREEN_H } from './constants';
import { OW_ROADS, TOWN_BY_ID, atlasToWorld } from '../data/lore';
import { overworldHeight, distanceToRoad } from './buildOverworld';
import { CLASS_OPTIONS as CLASS_BONUSES } from './constants';

const GOLD = '#e2c377';
const PALE = '#e6dfc8';
const DIM = '#9a9587';

let bakedMap: HTMLCanvasElement | null = null;

function getBakedMapCanvas(): HTMLCanvasElement {
  if (bakedMap) return bakedMap;
  const N = 160;
  const c = document.createElement('canvas');
  c.width = N; c.height = N;
  const g = c.getContext('2d')!;
  for (let py = 0; py < N; py++) {
    for (let px = 0; px < N; px++) {
      const ax = (px / N) * 100, az = (py / N) * 100;
      const w = atlasToWorld(ax, az);
      const h = overworldHeight(w.x, w.z);
      let col: [number, number, number];
      if (h < -3.5) col = [24, 42, 62];
      else if (h < 0.3) col = [36, 66, 84];
      else if (h < 1.8) col = [96, 88, 68];
      else if (az > 73.5) col = [68, 64, 74];
      else if (ax > 57 && az < 32) col = h > 28 ? [130, 136, 148] : [86, 80, 82];
      else if (ax > 69 && az > 33 && az < 63) col = [34, 58, 38];
      else col = [66, 84, 50];
      // Roads baked into map canvas (King's Road & roads)
      if (h >= 0.5 && distanceToRoad(w.x, w.z) < 5.5) col = [148, 124, 82];
      // Region tints
      if (ax > 15 && ax < 30) col = [col[0] * 0.85 | 0, col[1] | 0, col[2] * 1.1 | 0];
      g.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`;
      g.fillRect(px, py, 1, 1);
    }
  }
  // Draw faint region outlines / compass grid lines
  g.strokeStyle = 'rgba(230,215,170,0.14)';
  g.lineWidth = 0.6;
  for (let i = 20; i < 100; i += 20) {
    g.beginPath(); g.moveTo((i / 100) * N, 0); g.lineTo((i / 100) * N, N); g.stroke();
    g.beginPath(); g.moveTo(0, (i / 100) * N); g.lineTo(N, (i / 100) * N); g.stroke();
  }
  bakedMap = c;
  return c;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function drawBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, ratio: number, color: string, highlight: string, back = 'rgba(12,10,14,0.85)') {
  ctx.fillStyle = back;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  ctx.strokeStyle = '#5d5038';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x) - 0.5, Math.round(y) - 0.5, Math.round(w) + 1, Math.round(h) + 1);
  const fw = Math.max(0, Math.round(w * Math.max(0, Math.min(1, ratio))));
  if (fw > 0) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), fw, Math.round(h));
    ctx.fillStyle = highlight;
    ctx.fillRect(Math.round(x), Math.round(y), fw, 1);
  }
}

function drawFlaskIcon(ctx: CanvasRenderingContext2D, x: number, y: number, filled: boolean) {
  // Cork
  ctx.fillStyle = '#6c5030';
  ctx.fillRect(x + 2, y, 3, 2);
  // Neck & body
  ctx.fillStyle = filled ? '#9c2428' : '#2b2830';
  ctx.fillRect(x + 1, y + 2, 5, 1);
  ctx.fillRect(x, y + 3, 7, 5);
  if (filled) {
    ctx.fillStyle = '#e86860';
    ctx.fillRect(x + 1, y + 3, 2, 2);
  }
  ctx.strokeStyle = '#b8ad96';
  ctx.lineWidth = 1;
  ctx.strokeRect(x - 0.5, y + 2.5, 8, 6);
}

function drawPortrait(ctx: CanvasRenderingContext2D, images: Record<string, HTMLImageElement>, texKey: string, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = '#121420';
  ctx.fillRect(x, y, w, h);
  const img = images[texKey] || images.hero_atlas;
  if (!img || !img.complete || img.naturalWidth === 0) return;
  let f = HERO_FRAMES[4];
  if (texKey === 'boss_atlas') {
    f = BOSS_FRAMES[0];
  }
  // Crop head & shoulders from upper part of content box
  const cw = f.w;
  const cropW = texKey === 'boss_atlas' ? 38 : Math.round(cw * 0.56);
  const cropH = texKey === 'boss_atlas' ? 38 : Math.round(f.h * 0.56);
  const sx = f.u + Math.floor((cw - cropW) * 0.45);
  const sy = f.y + (texKey === 'boss_atlas' ? 0 : 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, sx, sy, cropW, cropH, x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = '#8e7645';
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

function drawMiniControlsStrip(ctx: CanvasRenderingContext2D) {
  // Tiny PS button legend bottom-right when exploring
  ctx.fillStyle = 'rgba(8,10,16,0.55)';
  ctx.fillRect(196, 226, 122, 12);
  drawText(ctx, 'ESC MENU', 201, 229, '#c8c0ae', 1, 'left', false);
  drawText(ctx, 'M MAP', 242, 229, '#c8c0ae', 1, 'left', false);
  drawPadButton(ctx, 'triangle', 278, 231, 4);
  drawText(ctx, 'BLOCK', 284, 229, '#c8c0ae', 1, 'left', false);
}

export function renderHud(ctx: CanvasRenderingContext2D, m: HudModel, images: Record<string, HTMLImageElement>) {
  ctx.clearRect(0, 0, SCREEN_W, SCREEN_H);
  ctx.imageSmoothingEnabled = false;

  if (m.mode === 'boot') {
    ctx.fillStyle = '#020307';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    const t = m.bootTime;
    // PS-inspired faceted crystal diamond with 4 classic jewel colours
    const grow = Math.min(1, t / 0.7);
    ctx.save();
    ctx.globalAlpha = Math.min(1, t / 0.4);
    const cx = 160, cy = 92, s = 34 * grow;
    const facets = [
      ['#e04040', [[0, -s], [s * 0.45, -s * 0.2], [0, s], [-s * 0.22, 0]]],
      ['#4d8be8', [[s * 0.45, -s * 0.2], [s * 0.85, s * 0.05], [0, s]]],
      ['#e8c84c', [[-s * 0.85, s * 0.05], [-s * 0.45, -s * 0.2], [s * 0.45, -s * 0.2]]],
      ['#4cc878', [[0, -s], [-s * 0.45, -s * 0.2], [s * 0.1, -s * 0.1]]],
    ] as Array<[string, number[][]]>;
    for (const [col, pts] of facets) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(pts[0][0] + cx, pts[0][1] + cy);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0] + cx, pts[k][1] + cy);
      ctx.closePath();
      ctx.fill();
    }
    // Dark hollow diamond centre
    ctx.fillStyle = '#0a0c14';
    ctx.fillRect(cx - 5, cy - 5, 10, 10);
    drawText(ctx, 'ALDERICH', 160, 140, PALE, 2, 'center');
    drawText(ctx, 'A PSX HOME-BREW CHRONICLE', 160, 166, '#8f99b4', 1, 'center');
    drawText(ctx, 'NTSC 320x240 · YEAR 413', 160, 222, '#5e6578', 1, 'center');
    drawText(ctx, 'PRESS ANY KEY TO SKIP', 160, 210, '#43495a', 1, 'center');
    ctx.restore();
    return;
  }

  if (m.mode === 'title') {
    // Atmospheric live 3D vista behind dark gradient bands
    ctx.fillStyle = 'rgba(8, 10, 18, 0.42)';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    ctx.fillStyle = 'rgba(8, 10, 18, 0.62)';
    ctx.fillRect(0, 0, SCREEN_W, 118);
    ctx.fillRect(0, 196, SCREEN_W, 44);

    const ui = images.ui_atlas;
    if (ui && ui.naturalWidth > 0) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(ui, UI_RECTS.flourish.u, UI_RECTS.flourish.y, UI_RECTS.flourish.w, UI_RECTS.flourish.h, 85, 18, 150, 22);
    }

    drawText(ctx, 'ALDERICH', 161, 47, '#5c1f22', 4, 'center', false);
    drawText(ctx, 'ALDERICH', 160, 44, GOLD, 4, 'center', true);
    drawText(ctx, 'THE GREY WIND', 160, 84, '#c8d2e4', 2, 'center');

    const items = ['NEW CHRONICLE', m.hasSave ? 'LOAD MEMORY CARD' : 'NO MEMORY CARD DATA', 'CONTROLS & KEYS'];
    items.forEach((label, i) => {
      const y = 124 + i * 22;
      const sel = m.titleIndex === i;
      const col = i === 1 && !m.hasSave ? '#5c5962' : sel ? GOLD : '#c6bfae';
      if (sel && !(i === 1 && !m.hasSave)) {
        ctx.fillStyle = 'rgba(199, 165, 92, 0.14)';
        ctx.fillRect(62, y - 4, 196, 16);
      }
      drawText(ctx, label, 160, y, col, 1, 'center');
      if (sel && !(i === 1 && !m.hasSave)) drawPadButton(ctx, 'cross', 76, y + 3, 5);
    });
    drawText(ctx, 'PRESS E / ENTER / START', 160, 205, '#c7b98e', 1, 'center');
    drawText(ctx, 'Canonical world of Aquaslopper/Alderich · Frostmoon 413', 160, 228, '#857e72', 1, 'center', false);
    return;
  }

  if (m.mode === 'class_select') {
    ctx.fillStyle = 'rgba(8, 10, 18, 0.78)';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    drawText(ctx, 'CHOOSE YOUR OATH', 160, 14, GOLD, 2, 'center');
    drawText(ctx, 'Heroes & oaths from canonical heroes.json', 160, 34, '#b8b0a0', 1, 'center');

    for (let i = 0; i < 3; i++) {
      const cls = CLASS_BONUSES[i];
      const x = 12 + i * 100, w = 92;
      const sel = m.classIndex === i;
      gothicPanel(ctx, x, 50, w, 146, sel ? 0.96 : 0.85, sel ? GOLD : '#584d38');
      drawText(ctx, cls.label.toUpperCase(), x + w / 2, 60, sel ? GOLD : PALE, 1, 'center');
      drawText(ctx, cls.sphere.toUpperCase(), x + w / 2, 72, '#9aa8cc', 1, 'center');
      drawPortrait(ctx, images, 'hero_atlas', x + 24, 84, 44, 48);
      // Wrap oath & bonus text in card width (~14 chars)
      const lines = [...wrapText(`"${cls.oath}"`, 13).slice(0, 3), ...wrapText(cls.bonus, 13).slice(0, 4)];
      lines.slice(0, 6).forEach((ln, li) => {
        drawText(ctx, ln, x + w / 2, 136 + li * 9, li < 2 ? '#c4bba6' : '#a9a28f', 1, 'center');
      });
      ctx.fillStyle = sel ? GOLD : '#55503f';
      ctx.fillRect(x + 20, 194, w - 40, 1);
    }
    drawText(ctx, 'LEFT/RIGHT CHOOSE · ✕ E BEGIN', 160, 212, GOLD, 1, 'center');
    drawText(ctx, 'Press Space / Circle to go back', 160, 227, DIM, 1, 'center');
    return;
  }

  if (m.mode === 'pause' && m.menu) {
    if (m.mode === 'pause' && m.menu) {
      drawMenuScreen(ctx, m.menu);
      return;
    }
  }

  if (m.mode === 'controls') {
    drawControlsScreen(ctx, m.titleIndex);
    return;
  }

  if (m.mode === 'map') {
    drawMapScreen(ctx, m, images);
    // Small vitals bar faintly on top? Clean map full-screen.
    return;
  }

  if (m.mode === 'dead') {
    renderWorldHud(ctx, m, images);
    ctx.fillStyle = 'rgba(8, 4, 8, 0.72)';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    drawText(ctx, 'YOU DIED', 160, 92, '#b62d2d', 4, 'center');
    drawText(ctx, 'The Grey Wind gathers what remains.', 160, 136, '#c8bfb0', 1, 'center');
    drawPadButton(ctx, 'cross', 98, 170, 5);
    drawText(ctx, 'RISE AT YOUR LAST FAR LANTERN', 108, 167, GOLD, 1, 'left');
    return;
  }

  if (m.mode === 'ending') {
    ctx.fillStyle = '#0b0c13';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    const ui = images.ui_atlas;
    if (ui && ui.naturalWidth > 0) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(ui, UI_RECTS.flourish.u, UI_RECTS.flourish.y, UI_RECTS.flourish.w, UI_RECTS.flourish.h, 85, 10, 150, 24);
    }
    drawText(ctx, m.endingTitle, 160, 38, GOLD, 2, 'center');
    let yy = 64;
    for (const p of m.endingLines.slice(0, 4)) {
      for (const ln of wrapText(p, 46).slice(0, 3)) {
        drawText(ctx, ln, 160, yy, '#d5cdb8', 1, 'center');
        yy += 10;
      }
      yy += 3;
    }
    m.endingStats.slice(0, 3).forEach((s, i) => {
      drawText(ctx, s, 160, 150 + i * 10, '#a8a08c', 1, 'center');
    });
    const opts = ['RETURN TO ALDERICH (CONTINUE EXPLORING)', 'VIEW SOURCE & DOWNLOAD'];
    opts.forEach((o, i) => {
      const y = 196 + i * 16;
      const sel = m.endingIndex === i;
      if (sel) {
        ctx.fillStyle = 'rgba(199,165,92,0.2)';
        ctx.fillRect(22, y - 3, 276, 14);
      }
      drawText(ctx, o, 160, y, sel ? GOLD : PALE, 1, 'center');
    });
    return;
  }

  // In-world modes ('playing', 'dialogue') and paused map transitions
  renderWorldHud(ctx, m, images);

  if (m.mode === 'dialogue' && m.dialogue) {
    drawDialogueBox(ctx, m.dialogue, images);
  }

  if (m.vanquishedTimer > 0) {
    const a = Math.min(1, m.vanquishedTimer, (3.2 - m.vanquishedTimer) * 2 + 0.4);
    ctx.save();
    ctx.globalAlpha = Math.min(1, a);
    ctx.fillStyle = 'rgba(40, 8, 12, 0.55)';
    ctx.fillRect(0, 90, SCREEN_W, 44);
    ctx.fillStyle = GOLD;
    ctx.fillRect(0, 90, SCREEN_W, 1);
    ctx.fillRect(0, 133, SCREEN_W, 1);
    drawText(ctx, 'VANQUISHED', 160, 101, '#e8c56c', 3, 'center');
    ctx.restore();
  }

  // Item popup overlay
  if (m.itemPopup && m.itemPopup.timer > 0 && m.mode !== 'dialogue') {
    const p = m.itemPopup;
    const bx = 44, by = 48, bw = 232, bh = 112;
    ctx.save();
    ctx.globalAlpha = Math.min(1, p.timer * 2);
    gothicPanel(ctx, bx, by, bw, bh, 0.94, '#d8b45c');
    if (images.ui_atlas && images.ui_atlas.naturalWidth > 0) {
      ctx.drawImage(images.ui_atlas, UI_RECTS.flourish.u, UI_RECTS.flourish.y, UI_RECTS.flourish.w, UI_RECTS.flourish.h, bx + 56, by + 4, 120, 14);
    }
    drawText(ctx, `RELIC FOUND · ${p.tier.toUpperCase()}`, 160, by + 17, GOLD, 1, 'center');
    drawText(ctx, p.name.toUpperCase(), 160, by + 29, '#fff1c4', 1, 'center');
    let yy = by + 43;
    for (const ln of wrapText(p.power, 36).slice(0, 2)) {
      drawText(ctx, ln, 160, yy, PALE, 1, 'center');
      yy += 9;
    }
    if (p.curse) {
      for (const ln of wrapText('Curse: ' + p.curse, 36).slice(0, 2)) {
        drawText(ctx, ln, 160, yy + 2, '#d18b88', 1, 'center');
        yy += 9;
      }
    }
    drawText(ctx, '✕ DISMISS', 160, by + bh - 11, '#9c8e6c', 1, 'center');
    ctx.restore();
  }

  if (m.fadeAlpha > 0) {
    ctx.fillStyle = `rgba(6, 7, 12, ${Math.min(1, m.fadeAlpha)})`;
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  }
}

function drawMenuScreen(ctx: CanvasRenderingContext2D, menu: NonNullable<HudModel['menu']>) {
  ctx.fillStyle = 'rgba(10, 12, 19, 0.94)';
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  drawText(ctx, menu.title, 160, 9, GOLD, 2, 'center');
  if (menu.subtitle) drawText(ctx, menu.subtitle, 160, 28, '#b8b0a0', 1, 'center');
  ctx.fillStyle = '#8e7645';
  ctx.fillRect(10, 41, 300, 1);

  // Left column list (scrolls around selected index)
  const lx = 8, lw = 146, topY = 48, rowH = 17, maxRows = 8;
  let start = 0;
  if (menu.rows.length > maxRows) {
    start = Math.max(0, Math.min(menu.rows.length - maxRows, menu.index - Math.floor(maxRows / 2)));
  }
  const end = Math.min(menu.rows.length, start + maxRows);
  for (let i = start; i < end; i++) {
    const r = menu.rows[i];
    const y = topY + (i - start) * rowH;
    const sel = i === menu.index;
    if (sel) {
      ctx.fillStyle = 'rgba(199, 165, 92, 0.22)';
      ctx.fillRect(lx, y - 2, lw, rowH - 1);
      ctx.fillStyle = GOLD;
      ctx.fillRect(lx, y - 2, 2, rowH - 1);
    }
    const label = r.label.length > 23 ? r.label.slice(0, 23) : r.label;
    drawText(ctx, label, lx + 5, y + 3, r.disabled ? '#6e6a62' : sel ? '#fff0bf' : PALE, 1, 'left');
  }

  // Right detail box
  gothicPanel(ctx, 160, 48, 152, 158, 0.92, '#7c6840');
  if (menu.detailTitle) {
    const dt = wrapText(menu.detailTitle, 23).slice(0, 2);
    dt.forEach((ln, i) => drawText(ctx, ln, 164, 54 + i * 9, GOLD, 1, 'left'));
  }
  const dStart = menu.detailTitle ? 74 : 54;
  if (menu.detailLines) {
    let yy = dStart;
    for (const ln of menu.detailLines) {
      for (const wrapped of wrapText(ln, 23)) {
        if (yy > 200) break;
        drawText(ctx, wrapped, 164, yy, wrapped.startsWith('CURSE') || wrapped.startsWith('Curse') ? '#d18b88' : '#cfc7b4', 1, 'left');
        yy += 9;
      }
    }
  }

  drawText(ctx, menu.footer, 160, 223, '#d5c59a', 1, 'center');
}

function drawControlsScreen(ctx: CanvasRenderingContext2D, tab = 0) {
  void tab;
  ctx.fillStyle = '#0e1018';
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  drawText(ctx, 'CONTROLS', 160, 10, GOLD, 2, 'center');
  ctx.fillStyle = '#8e7645';
  ctx.fillRect(16, 30, 288, 1);

  const rows: Array<{ btn: 'cross' | 'circle' | 'square' | 'triangle' | null; sym?: string; label: string; keys: string }> = [
    { btn: 'square', label: 'SWORD COMBO', keys: 'J / X / Click' },
    { btn: 'circle', label: 'DODGE ROLL', keys: 'Space' },
    { btn: 'cross', label: 'INTERACT / TALK', keys: 'E / Enter' },
    { btn: 'triangle', label: 'GUARD (HOLD)', keys: 'K / C / RMB' },
    { btn: null, sym: 'R1', label: 'CAST SPELL', keys: 'F' },
    { btn: null, sym: 'L1', label: 'LOCK-ON FOE', keys: 'Tab / L' },
    { btn: null, sym: 'FL', label: 'VEIL FLASK', keys: 'R / 1' },
    { btn: null, sym: 'MV', label: 'MOVE / TURN CAM', keys: 'WASD / ←→' },
    { btn: null, sym: 'ST', label: 'MENU / MAP', keys: 'Esc / M' },
  ];
  rows.forEach((r, i) => {
    const y = 38 + i * 19;
    if (r.btn) drawPadButton(ctx, r.btn, 26, y + 3, 6);
    else drawText(ctx, r.sym || '', 26, y + 1, '#d5c9a8', 1, 'center');
    drawText(ctx, r.label, 42, y + 1, PALE, 1, 'left');
    drawText(ctx, r.keys, 304, y + 1, GOLD, 1, 'right');
  });
  drawText(ctx, 'Gamepads supported · P: CPU scanline profiler', 160, 214, '#9ea8c0', 1, 'center');
  drawPadButton(ctx, 'circle', 86, 227, 5);
  drawText(ctx, 'BACK (Esc / Space)', 96, 224, GOLD, 1, 'left');
}

function renderWorldHud(ctx: CanvasRenderingContext2D, m: HudModel, images: Record<string, HTMLImageElement>) {
  // Compass bar centered at top
  ctx.fillStyle = 'rgba(10, 12, 20, 0.55)';
  ctx.fillRect(118, 4, 84, 14);
  ctx.strokeStyle = 'rgba(199, 165, 92, 0.35)';
  ctx.strokeRect(118.5, 4.5, 83, 13);
  // Canonical map: atlas.y grows south (+Z world = South), atlas.x grows east (+X world = East).
  const cards: Array<[string, number]> = [
    ['S', 0],
    ['E', Math.PI * 0.5],
    ['N', Math.PI],
    ['W', -Math.PI * 0.5],
  ];
  for (const [label, ang] of cards) {
    const diff = wrapAngle(ang - m.heading);
    if (Math.abs(diff) < 1.3) {
      const px = 160 - (diff / 1.3) * 38;
      drawText(ctx, label, px, 8, label === 'S' ? '#d8b35c' : '#dcd5c2', 1, 'center', true);
    }
  }
  // Golden Chronicle objective tick on compass
  if (m.objectiveBearing !== undefined) {
    const od = wrapAngle(m.objectiveBearing - m.heading);
    if (Math.abs(od) < 1.3) {
      const ox = Math.round(160 - (od / 1.3) * 38);
      ctx.fillStyle = '#ffd95a';
      ctx.fillRect(ox, 13, 2, 3);
    }
  }
  drawText(ctx, m.regionName.toUpperCase(), 160, 22, '#cbb98b', 1, 'center');

  // Vitals top-left with repo UI twin-tower seal cap
  const ui = images.ui_atlas;
  if (ui && ui.naturalWidth > 0) {
    ctx.drawImage(ui, UI_RECTS.capLeft.u, UI_RECTS.capLeft.y, UI_RECTS.capLeft.w, UI_RECTS.capLeft.h, 4, 5, 21, 28);
  }
  const hpRatio = m.hp / Math.max(1, m.maxHp);
  drawBar(ctx, 28, 8, 92, 8, hpRatio, '#b22a32', '#ee766a');
  if (m.hurtHp !== undefined && m.hurtHp > m.hp) {
    // Draw yellow damage trail behind red? Overlay yellow strip above remaining bar for readability
    const dw = Math.min(90, ((m.hurtHp - m.hp) / m.maxHp) * 92);
    ctx.fillStyle = '#e3b94e';
    ctx.fillRect(28 + (m.hp / m.maxHp) * 92, 10, dw, 2);
  }
  drawBar(ctx, 28, 19, 70, 4, m.mp / Math.max(1, m.maxMp), '#2f64b8', '#7fb4f0');
  drawBar(ctx, 28, 26, 82, 4, m.st / Math.max(1, m.maxSt), '#6f9438', '#b5dc6c');

  for (let i = 0; i < m.maxFlasks; i++) drawFlaskIcon(ctx, 28 + i * 11, 33, i < m.flasks);
  drawText(ctx, 'R', 28 + m.maxFlasks * 11 + 3, 35, '#d8cbb0', 1, 'left');

  // Crowns top-right
  ctx.fillStyle = '#d8b44a';
  ctx.fillRect(294, 10, 5, 5);
  ctx.fillStyle = '#fff0b0';
  ctx.fillRect(295, 11, 2, 2);
  drawText(ctx, String(m.crowns), 291, 10, GOLD, 1, 'right');

  // World-projected overlays
  for (const o of m.overlays) {
    if (o.x < -40 || o.x > 360 || o.y < -20 || o.y > 260) continue;
    if (o.kind === 'lock') {
      const cx = Math.round(o.x), cy = Math.round(o.y);
      const r = 8 + Math.sin(m.time * 8) * 1.5;
      ctx.strokeStyle = '#ffe08a';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy);
      ctx.closePath();
      ctx.stroke();
    } else if (o.kind === 'enemyHp') {
      const w = 26;
      drawBar(ctx, Math.round(o.x - w / 2), Math.round(o.y), w, 3, o.ratio || 0, '#c43c38', '#ff9480', 'rgba(10,8,12,0.85)');
    } else if (o.kind === 'dmg') {
      drawText(ctx, o.text || '', o.x, o.y, o.color || '#ffe9a8', 1, 'center');
    } else if (o.kind === 'warn') {
      drawText(ctx, '!', o.x, o.y - 4, '#ffbe3b', 2, 'center');
    } else if (o.kind === 'name') {
      drawText(ctx, o.text || '', o.x, o.y, 'rgba(230,224,208,0.9)', 1, 'center');
    }
  }

  // Area banner
  if (m.bannerTimer > 0) {
    const a = Math.min(1, m.bannerTimer * 1.4);
    ctx.save();
    ctx.globalAlpha = a;
    drawText(ctx, m.bannerTitle, 160, 60, GOLD, m.bannerTitle.length > 16 ? 1 : 2, 'center');
    ctx.fillStyle = 'rgba(226, 195, 119, 0.7)';
    ctx.fillRect(66, 79, 188, 1);
    drawText(ctx, m.bannerSub, 160, 84, '#d8d0be', 1, 'center');
    ctx.restore();
  }

  // Interaction prompt with Cross button badge (Step 2.3: CROSS: ENTER <NAME>)
  if (m.promptLabel && m.mode === 'playing') {
    const label = m.promptLabel;
    const tw = measureText(label, 1);
    const extraW = m.promptSkulls > 0 ? m.promptSkulls * 8 + 4 : 0;
    const pw = tw + extraW + 26;
    const py = m.bossActive ? 172 : 203;
    const px = Math.round(160 - pw / 2);
    gothicPanel(ctx, px, py, pw, 17, 0.82, '#9c8450');
    drawPadButton(ctx, 'cross', px + 11, py + 8, 5);
    drawText(ctx, label, px + 21, py + 5, PALE, 1, 'left');
    for (let k = 0; k < m.promptSkulls; k++) {
      drawSkull(ctx, px + 23 + tw + k * 8, py + 5, '#e8b0a0');
    }
  }

  // Boss full-width bottom health bar (Step 4.3 + ui_atlas ornaments)
  if (m.bossActive) {
    const bx = 28, bw = 264, by = 204;
    drawText(ctx, m.bossName.toUpperCase(), 160, 189, '#f0dfba', 1, 'center');
    drawBar(ctx, bx, by, bw, 9, m.bossHp / Math.max(1, m.bossMaxHp), '#9e1f26', '#e85c50', 'rgba(8,6,10,0.9)');
    if (ui && ui.naturalWidth > 0) {
      ctx.drawImage(ui, UI_RECTS.capLeft.u, UI_RECTS.capLeft.y, UI_RECTS.capLeft.w, UI_RECTS.capLeft.h, bx - 12, by - 7, 18, 24);
      ctx.drawImage(ui, UI_RECTS.capRight.u, UI_RECTS.capRight.y, UI_RECTS.capRight.w, UI_RECTS.capRight.h, bx + bw - 6, by - 7, 18, 24);
      ctx.drawImage(ui, UI_RECTS.flourish.u, UI_RECTS.flourish.y, UI_RECTS.flourish.w, UI_RECTS.flourish.h, 100, by + 11, 120, 13);
    }
  } else {
    drawMiniControlsStrip(ctx);
  }

  // Toasts bottom-left (Memory card saves, pickups, hints)
  if (m.toastTimer > 0 && m.toastText) {
    const w = Math.min(296, measureText(m.toastText, 1) + 12);
    ctx.fillStyle = 'rgba(12, 14, 22, 0.82)';
    ctx.fillRect(8, m.bossActive ? 166 : 183, w, 14);
    drawText(ctx, m.toastText, 12, m.bossActive ? 170 : 187, '#e8d28a', 1, 'left');
  }

  if (m.hurtFlash > 0) {
    ctx.fillStyle = `rgba(160, 20, 24, ${Math.min(0.55, m.hurtFlash * 0.7)})`;
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  }
  if (m.healFlash > 0) {
    ctx.fillStyle = `rgba(110, 210, 160, ${Math.min(0.35, m.healFlash * 0.45)})`;
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  }
  if (m.profilerVisible) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillRect(4, 52, 126, 22);
    drawText(ctx, `CPU: ${m.cpuScanlines}/262  ${m.fps}FPS`, 8, 56, m.cpuScanlines < 200 ? '#7ef29a' : '#ff7c6c', 1, 'left', false);
    drawText(ctx, `NTSC 320x240 · POLY OK`, 8, 66, '#8aa2c8', 1, 'left', false);
  }
}

function drawDialogueBox(ctx: CanvasRenderingContext2D, d: NonNullable<HudModel['dialogue']>, images: Record<string, HTMLImageElement>) {
  gothicPanel(ctx, 8, 144, 304, 91, 0.92, '#b39756');
  const ui = images.ui_atlas;
  if (ui && ui.naturalWidth > 0) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(ui, UI_RECTS.flourish.u, UI_RECTS.flourish.y, UI_RECTS.flourish.w, UI_RECTS.flourish.h, 98, 136, 124, 14);
  }
  drawPortrait(ctx, images, d.texKey, 16, 155, 52, 70);

  drawText(ctx, d.speaker, 76, 150, GOLD, 1, 'left');
  drawText(ctx, d.title, 302, 150, '#9da8c4', 1, 'right');

  if (!d.showChoices) {
    d.lines.slice(0, 5).forEach((ln, i) => {
      drawText(ctx, ln, 76, 165 + i * 11, PALE, 1, 'left');
    });
    drawText(ctx, d.promptText || 'E NEXT', 302, 224, GOLD, 1, 'right');
  } else {
    // Draw up to 5 choices
    d.choiceLabels.slice(0, 5).forEach((cl, i) => {
      const y = 163 + i * 13;
      const sel = i === d.selectedChoice;
      if (sel) {
        ctx.fillStyle = 'rgba(199, 165, 92, 0.22)';
        ctx.fillRect(74, y - 2, 232, 13);
      }
      drawText(ctx, sel ? '>' : ' ', 77, y, GOLD, 1, 'left');
      const clean = normalizeText(cl);
      const maxC = 36;
      drawText(ctx, clean.length > maxC ? clean.slice(0, maxC - 1) + '.' : clean, 87, y, sel ? '#fff0c0' : '#d2cab6', 1, 'left');
    });
  }
}

function drawMapScreen(ctx: CanvasRenderingContext2D, m: HudModel, images: Record<string, HTMLImageElement>) {
  ctx.fillStyle = '#10131b';
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  gothicPanel(ctx, 4, 4, 312, 232, 0.96, '#b39756');
  drawText(ctx, 'ATLAS OF ALDERICH', 14, 10, GOLD, 1, 'left');
  drawText(ctx, 'KEEPER\'S DIAGRAM · YR 413', 306, 10, '#9aa4bc', 1, 'right');

  const mapSize = 192;
  const mx = 12, my = 24;
  ctx.fillStyle = '#16202c';
  ctx.fillRect(mx, my, mapSize, mapSize);
  ctx.imageSmoothingEnabled = false;
  const base = getBakedMapCanvas();
  ctx.drawImage(base, mx, my, mapSize, mapSize);

  // Canonical roads drawn over for crispness (canonical OW_ROADS links)
  ctx.strokeStyle = 'rgba(214, 182, 116, 0.35)';
  ctx.lineWidth = 1;
  for (const [aId, bId] of OW_ROADS) {
    const a = TOWN_BY_ID[aId], b = TOWN_BY_ID[bId];
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(mx + (a.atlas.x / 100) * mapSize, my + (a.atlas.y / 100) * mapSize);
    ctx.lineTo(mx + (b.atlas.x / 100) * mapSize, my + (b.atlas.y / 100) * mapSize);
    ctx.stroke();
  }

  const icons = images.icons_atlas;
  for (const mk of m.mapMarkers) {
    const px = mx + (mk.atlasX / 100) * mapSize;
    const py = my + (mk.atlasZ / 100) * mapSize;
    if (icons && icons.naturalWidth > 0) {
      ctx.drawImage(icons, mk.icon * 64, 0, 64, 64, Math.round(px - 5), Math.round(py - 5), 10, 10);
    } else {
      ctx.fillStyle = mk.kind === 'ruin' ? '#b85c5c' : '#e8dcb0';
      ctx.fillRect(Math.round(px - 3), Math.round(py - 3), 6, 6);
    }
  }

  // Selected marker cursor bracket
  const sel = m.mapMarkers[m.mapIndex];
  if (sel) {
    const px = Math.round(mx + (sel.atlasX / 100) * mapSize);
    const py = Math.round(my + (sel.atlasZ / 100) * mapSize);
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px - 8, py - 8, 16, 16);
    drawText(ctx, sel.shortName.toUpperCase(), Math.max(mx + 4, Math.min(mx + mapSize - 4, px)), py - 20, '#fff0c0', 1, px > mx + mapSize - 50 ? 'right' : px < mx + 50 ? 'left' : 'center');
  }

  // Player position marker (pulsing gold arrow)
  const ppx = mx + (Math.max(0, Math.min(100, m.playerAtlasX)) / 100) * mapSize;
  const ppy = my + (Math.max(0, Math.min(100, m.playerAtlasZ)) / 100) * mapSize;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(Math.round(ppx) - 1, Math.round(ppy) - 1, 4, 4);
  ctx.fillStyle = '#e8b83c';
  ctx.fillRect(Math.round(ppx), Math.round(ppy), 2, 2);

  ctx.strokeStyle = '#9a8450';
  ctx.strokeRect(mx - 0.5, my - 0.5, mapSize + 1, mapSize + 1);
  // Compass N/E/S/W on map corners (atlas y grows south)
  drawText(ctx, 'N', mx + 6, my + 4, PALE, 1, 'left');
  drawText(ctx, 'S', mx + 6, my + mapSize - 10, PALE, 1, 'left');
  drawText(ctx, 'W', mx + 4, my + mapSize / 2, PALE, 1, 'left');

  // Right info column
  const rx = 210;
  if (sel) {
    const lines = wrapText(sel.shortName, 16).slice(0, 2);
    lines.forEach((ln, i) => drawText(ctx, ln, rx, 24 + i * 10, GOLD, 1, 'left'));
    drawText(ctx, sel.region, rx, 46, '#9fb8d8', 1, 'left');
    drawText(ctx, sel.typeLabel.slice(0, 16).toUpperCase(), rx, 56, '#c8beaa', 1, 'left');
    for (let k = 0; k < sel.threat; k++) drawSkull(ctx, rx + k * 8, 66, '#e89a8c');

    let yy = sel.threat > 0 ? 76 : 68;
    for (const ln of wrapText(sel.description, 15).slice(0, 8)) {
      drawText(ctx, ln, rx, yy, '#cfc7b4', 1, 'left');
      yy += 9;
    }
  }

  drawText(ctx, `POS ${Math.round(m.playerAtlasX)},${Math.round(m.playerAtlasZ)}`, 14, 222, '#cbb987', 1, 'left');
  drawText(ctx, '↑↓ PICK · ✕ RIDE TO · ○ CLOSE', 306, 222, GOLD, 1, 'right');
}
