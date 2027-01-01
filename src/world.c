#include "world.h"

/* Radii cover the pillar's diagonal; the lantern post is thin, its lamp sits
 * above head height. */
const AldObstacle ald_obstacles[ALD_OBSTACLE_COUNT] = {
    { ALD_LANTERN_X, ALD_LANTERN_Z, 14 },
    { ALD_BROKEN_PILLAR_A_X, ALD_BROKEN_PILLAR_A_Z, 26 },
    { ALD_BROKEN_PILLAR_B_X, ALD_BROKEN_PILLAR_B_Z, 26 },
    { ALD_ARCH_LEFT_X, ALD_ARCH_Z, 24 },
    { ALD_ARCH_RIGHT_X, ALD_ARCH_Z, 24 }
};
