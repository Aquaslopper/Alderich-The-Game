#include <stddef.h>
#include <psxapi.h>
#include <psxpad.h>
#include "input.h"
#include "ald_math.h"

/* BIOS pad storage is prepared once, before the gameplay loop. */
static uint32_t pad_buffers[2][9];
static uint16_t previous_held;

static int32_t clamp_axis(int32_t value) {
    if (value > 128) {
        return 128;
    }
    if (value < -128) {
        return -128;
    }
    return value;
}

void input_init(void) {
    InitPAD((uint8_t *)pad_buffers[0], 34, (uint8_t *)pad_buffers[1], 34);
    StartPAD();
    ChangeClearPAD(0);
    previous_held = 0;
}

void input_poll(AldInput *input) {
    PADTYPE *pad = (PADTYPE *)pad_buffers[0];
    int32_t x = 0;
    int32_t y = 0;
    int32_t look_x = 0;
    int32_t look_y = 0;

    input->held = 0;
    input->pressed = 0;
    input->connected = 0;

    if (pad->stat == 0 &&
        (pad->type == PAD_ID_DIGITAL || pad->type == PAD_ID_ANALOG_STICK ||
         pad->type == PAD_ID_ANALOG)) {
        input->connected = 1;
        input->held = (uint16_t)(~pad->btn);
        input->pressed = (uint16_t)(input->held & ~previous_held);

        /* With L1 held the D-pad orbits the camera (see game.c), so it must
         * not also walk the character.  The analog stick always moves. */
        if (!(input->held & PAD_L1)) {
            if (input->held & PAD_LEFT) {
                x = -128;
            } else if (input->held & PAD_RIGHT) {
                x = 128;
            }
            if (input->held & PAD_UP) {
                y = -128;
            } else if (input->held & PAD_DOWN) {
                y = 128;
            }
        }

        if (pad->type == PAD_ID_ANALOG_STICK || pad->type == PAD_ID_ANALOG) {
            int32_t lx = (int32_t)pad->ls_x - 128;
            int32_t ly = (int32_t)pad->ls_y - 128;
            int32_t rx = (int32_t)pad->rs_x - 128;
            int32_t ry = (int32_t)pad->rs_y - 128;
            if (ald_abs(lx) > 18) {
                x = clamp_axis(x + lx);
            }
            if (ald_abs(ly) > 18) {
                y = clamp_axis(y + ly);
            }
            if (ald_abs(rx) > 18) {
                look_x = rx;
            }
            if (ald_abs(ry) > 18) {
                look_y = ry;
            }
        }
    }

    input->move_x = x;
    input->move_y = y;
    input->look_x = look_x;
    input->look_y = look_y;
    previous_held = input->held;
}
