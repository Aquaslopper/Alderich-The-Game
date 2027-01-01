#ifndef ALDERICH_INPUT_H
#define ALDERICH_INPUT_H

#include <stdint.h>

typedef struct {
    uint16_t held;
    uint16_t pressed;
    int32_t move_x;
    int32_t move_y;
    int32_t look_x;
    int32_t look_y;
    int32_t connected;
} AldInput;

void input_init(void);
void input_poll(AldInput *input);

#endif /* ALDERICH_INPUT_H */
