#include <stddef.h>
#include <string.h>
#include "world_atlas.h"

static int id_is(const char *left, const char *right) {
    return left != NULL && right != NULL && strcmp(left, right) == 0;
}

int32_t alderich_world_settlement_count(void) {
    return ALDERICH_WORLD_SETTLEMENT_COUNT;
}

const AlderichWorldSettlement *alderich_world_settlement_at_index(int32_t index) {
    if (index < 0 || index >= ALDERICH_WORLD_SETTLEMENT_COUNT) {
        return NULL;
    }
    return &alderich_world_settlements[index];
}

const AlderichWorldSettlement *alderich_world_settlement_by_id(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_WORLD_SETTLEMENT_COUNT; ++i) {
        if (id_is(alderich_world_settlements[i].id, id)) {
            return &alderich_world_settlements[i];
        }
    }
    return NULL;
}

const AlderichWorldSettlement *alderich_world_settlement_at(int16_t atlas_x, int16_t atlas_y) {
    int32_t i;
    for (i = 0; i < ALDERICH_WORLD_SETTLEMENT_COUNT; ++i) {
        if (alderich_world_settlements[i].atlas_x == atlas_x &&
            alderich_world_settlements[i].atlas_y == atlas_y) {
            return &alderich_world_settlements[i];
        }
    }
    return NULL;
}

int32_t alderich_world_landmark_count(void) {
    return ALDERICH_WORLD_LANDMARK_COUNT;
}

const AlderichWorldLandmark *alderich_world_landmark_at_index(int32_t index) {
    if (index < 0 || index >= ALDERICH_WORLD_LANDMARK_COUNT) {
        return NULL;
    }
    return &alderich_world_landmarks[index];
}

const AlderichWorldLandmark *alderich_world_landmark_by_id(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_WORLD_LANDMARK_COUNT; ++i) {
        if (id_is(alderich_world_landmarks[i].id, id)) {
            return &alderich_world_landmarks[i];
        }
    }
    return NULL;
}

int32_t alderich_world_ruin_count(void) {
    return ALDERICH_WORLD_RUIN_COUNT;
}

const AlderichWorldRuin *alderich_world_ruin_at_index(int32_t index) {
    if (index < 0 || index >= ALDERICH_WORLD_RUIN_COUNT) {
        return NULL;
    }
    return &alderich_world_ruins[index];
}

const AlderichWorldRuin *alderich_world_ruin_by_id(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_WORLD_RUIN_COUNT; ++i) {
        if (id_is(alderich_world_ruins[i].id, id)) {
            return &alderich_world_ruins[i];
        }
    }
    return NULL;
}

int32_t alderich_world_region_count(void) {
    return ALDERICH_WORLD_REGION_COUNT;
}

const AlderichWorldRegion *alderich_world_region_at_index(int32_t index) {
    if (index < 0 || index >= ALDERICH_WORLD_REGION_COUNT) {
        return NULL;
    }
    return &alderich_world_regions[index];
}
