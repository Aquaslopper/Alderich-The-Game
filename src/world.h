#ifndef ALDERICH_WORLD_H
#define ALDERICH_WORLD_H

#include <stdint.h>
#include "alderich.h"

/* Outer Gate courtyard layout, in whole world units.  Gameplay collision and
 * the renderer both read these so the ruins you see are the ruins you hit. */

#define ALD_ARENA_EDGE 540                        /* battlement centre line */
#define ALD_ARENA_LIMIT 500                       /* furthest an actor may stand */
#define ALD_CAMERA_LIMIT (ALD_ARENA_EDGE - 30)    /* camera stays inside the walls */

#define ALD_LANTERN_X 220
#define ALD_LANTERN_Z 300
#define ALD_BROKEN_PILLAR_A_X (-250)
#define ALD_BROKEN_PILLAR_A_Z (-400)
#define ALD_BROKEN_PILLAR_B_X 360
#define ALD_BROKEN_PILLAR_B_Z 380
#define ALD_ARCH_LEFT_X 150
#define ALD_ARCH_RIGHT_X 290
#define ALD_ARCH_Z 440

/* Upright cylinders that block actors. */
typedef struct {
    int32_t x;
    int32_t z;
    int32_t radius;
} AldObstacle;

#define ALD_OBSTACLE_COUNT 5
extern const AldObstacle ald_obstacles[ALD_OBSTACLE_COUNT];

#endif /* ALDERICH_WORLD_H */
