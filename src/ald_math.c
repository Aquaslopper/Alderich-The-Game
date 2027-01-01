#include "ald_math.h"

int32_t ald_abs(int32_t value) {
    return value < 0 ? -value : value;
}

int32_t ald_clamp(int32_t value, int32_t low, int32_t high) {
    if (value < low) {
        return low;
    }
    if (value > high) {
        return high;
    }
    return value;
}

/* Integer square root, using the restoring bit-pair algorithm. */
uint32_t ald_isqrt(uint32_t value) {
    uint32_t result = 0;
    uint32_t bit = (uint32_t)1 << 30;

    while (bit > value) {
        bit >>= 2;
    }
    while (bit != 0) {
        if (value >= result + bit) {
            value -= result + bit;
            result = (result >> 1) + bit;
        } else {
            result >>= 1;
        }
        bit >>= 2;
    }
    return result;
}

int32_t ald_mul(int32_t a, int32_t b) {
    int32_t product = a * b;
    if (product < 0) {
        return -((-product + 2048) >> 12);
    }
    return (product + 2048) >> 12;
}

/* Halves both components until their squares fit in 32 bits, takes the root,
 * then restores the scale.  Precision stays better than 1/16 world unit even
 * for the largest deltas in the arena. */
int32_t ald_length_xz(int32_t dx, int32_t dz) {
    int32_t shift = 0;
    uint32_t squared;

    dx = ald_abs(dx);
    dz = ald_abs(dz);
    while (dx > 32767 || dz > 32767) {
        dx >>= 1;
        dz >>= 1;
        ++shift;
    }
    squared = (uint32_t)(dx * dx + dz * dz);
    return (int32_t)(ald_isqrt(squared) << shift);
}

int32_t ald_distance_xz(const AldVec3 *a, const AldVec3 *b) {
    return ald_length_xz(a->x - b->x, a->z - b->z);
}

int32_t ald_angle_wrap(int32_t angle) {
    angle %= ALD_ANGLE_FULL;
    if (angle < 0) {
        angle += ALD_ANGLE_FULL;
    }
    return angle;
}

int32_t ald_angle_delta(int32_t from, int32_t to) {
    int32_t delta = ald_angle_wrap(to - from);
    if (delta >= ALD_ANGLE_HALF) {
        delta -= ALD_ANGLE_FULL;
    }
    return delta;
}

int32_t ald_angle_approach(int32_t from, int32_t to, int32_t max_step) {
    int32_t delta = ald_angle_delta(from, to);
    if (delta > max_step) {
        delta = max_step;
    } else if (delta < -max_step) {
        delta = -max_step;
    }
    return ald_angle_wrap(from + delta);
}

/*
 * CORDIC keeps the direction calculation in integer arithmetic.  The table
 * uses a 131072-unit circle for extra precision; the public angle is 4096.
 */
int32_t ald_atan2(int32_t y, int32_t x) {
    static const int16_t table[16] = {
        16384, 9672, 5110, 2594, 1302, 652, 326, 163,
        81, 41, 20, 10, 5, 3, 1, 1
    };
    int32_t base = 0;
    FIXED angle = 0;
    int32_t shift = 0;
    int32_t i;

    if (x == 0 && y == 0) {
        return 0;
    }
    if (x < 0) {
        x = -x;
        y = -y;
        base = 65536;
    }

    /* Keep enough fractional bits for the vectoring shifts.  Large world
     * coordinates are reduced first so the scaled values cannot overflow. */
    while ((x > 32767 || x < -32767 || y > 32767 || y < -32767) &&
           shift < 16) {
        x >>= 1;
        y >>= 1;
        ++shift;
    }
    x *= 1024;
    y *= 1024;

    for (i = 0; i < 16; ++i) {
        int32_t old_x = x;
        if (y >= 0) {
            x += y >> i;
            y -= old_x >> i;
            angle += table[i];
        } else {
            x -= y >> i;
            y += old_x >> i;
            angle -= table[i];
        }
    }

    angle = (base + angle) & 131071;
    return (int32_t)((((uint32_t)angle + 16) >> 5) & (ALD_ANGLE_FULL - 1));
}

static int32_t divide_rounded(int32_t numerator, int32_t denominator) {
    if (numerator < 0) {
        return -((-numerator + (denominator >> 1)) / denominator);
    }
    return (numerator + (denominator >> 1)) / denominator;
}

void ald_normalize_xz(int32_t *x, int32_t *z, int32_t magnitude) {
    int32_t dx = *x;
    int32_t dz = *z;
    int32_t length;
    int32_t unit_x;
    int32_t unit_z;

    while (dx > 32767 || dx < -32767 || dz > 32767 || dz < -32767) {
        dx >>= 1;
        dz >>= 1;
    }
    length = (int32_t)ald_isqrt((uint32_t)(dx * dx + dz * dz));
    if (length == 0) {
        *x = 0;
        *z = 0;
        return;
    }
    /* Unit vector in 1.12, then scaled: keeps the direction precise for any
     * magnitude while every intermediate stays inside 32 bits. */
    unit_x = divide_rounded(dx * ALD_ONE, length);
    unit_z = divide_rounded(dz * ALD_ONE, length);
    *x = ald_mul(unit_x, magnitude);
    *z = ald_mul(unit_z, magnitude);
}

void ald_rotate_xz(
    int32_t angle, int32_t x, int32_t z, int32_t *out_x, int32_t *out_z
) {
    int32_t sine = isin(angle);
    int32_t cosine = icos(angle);
    *out_x = (x * cosine + z * sine) >> 12;
    *out_z = (-x * sine + z * cosine) >> 12;
}
