#ifndef ALDERICH_PORTALS_H
#define ALDERICH_PORTALS_H

#include <stdint.h>
#include "game.h"

/* ---------------------------------------------------------------------------
 * Zone identifiers and transition timing (Step 2.3).
 *
 * There is ONE local-zone template (ALD_ZONE_LOCAL): the Outer Gate courtyard
 * arena built in render.c / world.c.  Which place the knight stepped through
 * is carried in game->local_zone (an index into the portal table) or, for a
 * road encounter, in game->encounter_index.  The template never duplicates
 * geometry or combat code per town: only banner, Grey Wind mist, foe stats and
 * tint are looked up from the portal/encounter record.
 * ------------------------------------------------------------------------- */
enum {
    ALD_ZONE_LOCAL = 0,
    ALD_ZONE_OVERWORLD = 1
};
/* Kept as a readable alias for the original courtyard zone number. */
#define ALD_ZONE_OUTER_GATE ALD_ZONE_LOCAL

#define ALD_TRANSITION_FRAMES 20            /* 1/3 s out + 1/3 s in at 60 Hz */
#define ALD_PORTAL_PROMPT_RADIUS ALD_FX(115)
#define ALD_EXIT_PROMPT_RADIUS ALD_FX(130)
#define ALD_ENCOUNTER_TRIGGER_RADIUS ALD_FX(60)
#define ALD_ENCOUNTER_COOLDOWN 600          /* 10 s before a road foe respawns */

/* An interactive overworld gate at a canonical coordinate.  world_x/world_z
 * are whole world units, derived from (atlas - 50) * ALD_OW_ATLAS_SCALE. */
typedef struct {
    const char *id;
    const char *name;           /* uppercase name used in CROSS: ENTER <NAME> */
    const char *banner;         /* local-zone area banner */
    const char *enemy_name;     /* combat HUD monster label */
    int32_t atlas_x;
    int32_t atlas_y;
    int32_t world_x;
    int32_t world_z;
    int32_t mist[3];            /* Grey Wind / local fog clear colour, 0..255 */
    int32_t enemy_tint[3];      /* billboard modulation, 128 = unchanged */
    int32_t enemy_health;
    int32_t enemy_damage;
    int32_t enemy_speed;        /* 1.19.12 units per frame */
    int32_t gate_tint[3];       /* lantern flame tint on the gate keystone */
} AldPortal;

/* A roaming road encounter: a canonical road midpoint the wraith paces
 * around, and the local-zone encounter it starts when the knight walks in. */
typedef struct {
    const char *name;
    const char *banner;
    int32_t atlas_x;
    int32_t atlas_y;
    int32_t world_x;
    int32_t world_z;
    int32_t patrol_x;           /* half-amplitude in whole world units */
    int32_t patrol_z;
    int32_t phase;              /* 0..511, spreads the pack out */
    int32_t mist[3];
    int32_t tint[3];
    int32_t health;
    int32_t damage;
    int32_t speed;
} AldEncounter;

int32_t portal_count(void);
const AldPortal *portal_at_index(int32_t index);
const AldPortal *portal_by_id(const char *id);
const AldPortal *portal_at_atlas(int32_t atlas_x, int32_t atlas_y);
/* Nearest portal whose squared distance is < max_radius_fixed^2, or -1. */
int32_t portal_nearest(int32_t x_fixed, int32_t z_fixed,
                       int32_t max_radius_fixed);

int32_t encounter_count(void);
const AldEncounter *encounter_at_index(int32_t index);
/* Patrol position of a wraith at `frame`, in 1.19.12 world coordinates. */
void encounter_position(const AldEncounter *encounter, int32_t frame,
                        int32_t *x_fixed, int32_t *z_fixed);
/* First unrestrained encounter inside max_radius_fixed, or -1. */
int32_t encounter_nearest(int32_t x_fixed, int32_t z_fixed,
                          int32_t max_radius_fixed, int32_t frame);
void encounter_suppress(int32_t index, int32_t frames);
int32_t encounter_suppressed(int32_t index);
void encounter_tick(void);

#endif /* ALDERICH_PORTALS_H */
