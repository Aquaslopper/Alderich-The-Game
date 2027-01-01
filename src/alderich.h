#ifndef ALDERICH_H
#define ALDERICH_H

#include <stdint.h>
#include <psxgte.h>

typedef int32_t FIXED;

/* PSn00bSDK defines ONE as (1 << 12).  Keep the project's contract explicit. */
#undef ONE
#define ONE 4096
#define ALD_ONE ONE

/* World coordinates (positions, speeds, radii) are 1.19.12 fixed point:
 * 4096 == one world unit.  ALD_FX converts a whole number of units. */
#define ALD_FX(units) ((int32_t)(units) * ALD_ONE)
#define ALD_TO_UNITS(fixed) ((int32_t)(fixed) >> 12)

#define ALD_ANGLE_FULL 4096
#define ALD_ANGLE_HALF 2048
#define ALD_ANGLE_QUARTER 1024

#define ALD_SCREEN_W 320
#define ALD_SCREEN_H 240

#endif /* ALDERICH_H */
