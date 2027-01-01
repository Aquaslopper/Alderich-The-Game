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
        input_poll(&input);
        game_update(&game, &input);
        render_draw(&game);
    }

    return 0;
}
