#ifndef ALDERICH_MATH_H
#define ALDERICH_MATH_H

#include <stdint.h>
#include "alderich.h"

typedef struct {
    int32_t x;
    int32_t y;
    int32_t z;
} AldVec3;

int32_t ald_abs(int32_t value);
int32_t ald_clamp(int32_t value, int32_t low, int32_t high);
uint32_t ald_isqrt(uint32_t value);
int32_t ald_distance_xz(const AldVec3 *a, const AldVec3 *b);

int32_t ald_angle_wrap(int32_t angle);
int32_t ald_angle_delta(int32_t from, int32_t to);
int32_t ald_angle_approach(int32_t from, int32_t to, int32_t max_step);

/* Integer CORDIC: angle zero is +Z and positive angles turn toward +X. */
int32_t ald_atan2(int32_t y, int32_t x);

void ald_normalize_xz(int32_t *x, int32_t *z, int32_t magnitude);
void ald_rotate_xz(
    int32_t angle, int32_t x, int32_t z, int32_t *out_x, int32_t *out_z
);

#endif /* ALDERICH_MATH_H */
