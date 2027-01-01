#include <psxpad.h>
#include "game.h"
#include "input.h"
#include "render.h"

static AldGame game;

int main(void) {
    render_init();
    input_init();
    game_init(&game);

    for (;;) {
        AldInput input;
        /* Top of frame: reset the Root Counter 1 scanline profiler so the
         * flip-time sample covers input + game_update() + render_draw(). */
        render_frame_begin();
        input_poll(&input);
        render_profiler_poll(input.pressed);   /* SELECT toggles the readout */
        game_update(&game, &input);
        render_draw(&game);
    }

    return 0;
}
