#ifndef ALDERICH_RENDER_H
#define ALDERICH_RENDER_H

#include <stdint.h>
#include "game.h"

void render_init(void);
void render_draw(const AldGame *game);

/* Scanline profiler (PS1 Root Counter 1 / HBlank counter).
 *
 * Call render_frame_begin() at the top of every frame, before input poll,
 * game_update() and render_draw().  In flip_buffers() the counter is sampled
 * just before VSync(0): that reading is the exact number of NTSC scanlines
 * (262 per frame) the CPU spent on game_update()+render_draw().  Values over
 * 262 drop the game to 30 FPS.
 *
 * render_profiler_poll() toggles the top-right "CPU:XXX/262 / PRIMS:XXXX"
 * readout on a SELECT-button edge (the readout is on by default). */
void render_frame_begin(void);
void render_profiler_poll(uint16_t pressed_bits);
void render_profiler_toggle(void);
int32_t render_profiler_scanlines(void);
int32_t render_profiler_prims(void);

#endif /* ALDERICH_RENDER_H */
