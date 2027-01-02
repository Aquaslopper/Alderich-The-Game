#ifndef ALDERICH_WORLD_ATLAS_H
#define ALDERICH_WORLD_ATLAS_H

#include <stdint.h>
#include "world_atlas_data.h"

/* Read-only accessors over the canonical Alderich world snapshot compiled by
 * tools/sync_alderich.py.  Every lookup is a linear scan over a small const
 * table; the overworld renderer calls these only on zone entry, never per
 * frame. */

int32_t alderich_world_settlement_count(void);
const AlderichWorldSettlement *alderich_world_settlement_at_index(int32_t index);
const AlderichWorldSettlement *alderich_world_settlement_by_id(const char *id);
/* Exact match on the canonical schematic atlas percentage (0-100). */
const AlderichWorldSettlement *alderich_world_settlement_at(int16_t atlas_x, int16_t atlas_y);

int32_t alderich_world_landmark_count(void);
const AlderichWorldLandmark *alderich_world_landmark_at_index(int32_t index);
const AlderichWorldLandmark *alderich_world_landmark_by_id(const char *id);

int32_t alderich_world_ruin_count(void);
const AlderichWorldRuin *alderich_world_ruin_at_index(int32_t index);
const AlderichWorldRuin *alderich_world_ruin_by_id(const char *id);

int32_t alderich_world_region_count(void);
const AlderichWorldRegion *alderich_world_region_at_index(int32_t index);

#endif /* ALDERICH_WORLD_ATLAS_H */
