#include <stddef.h>
#include <string.h>
#include "lore.h"
#include "lore_data.h"

static int id_is(const char *left, const char *right) {
    return left != NULL && right != NULL && strcmp(left, right) == 0;
}

const char *alderich_lore_town_name(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_LORE_TOWNS_COUNT; ++i) {
        if (id_is(alderich_lore_towns[i].id, id)) {
            return alderich_lore_towns[i].name;
        }
    }
    return "Unknown";
}

const char *alderich_lore_monster_name(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_LORE_MONSTERS_COUNT; ++i) {
        if (id_is(alderich_lore_monsters[i].id, id)) {
            return alderich_lore_monsters[i].name;
        }
    }
    return "Unknown";
}

const char *alderich_lore_hero_name(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_LORE_HEROES_COUNT; ++i) {
        if (id_is(alderich_lore_heroes[i].id, id)) {
            return alderich_lore_heroes[i].name;
        }
    }
    return "Unknown";
}

const char *alderich_lore_artifact_name(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_LORE_ARTIFACTS_COUNT; ++i) {
        if (id_is(alderich_lore_artifacts[i].id, id)) {
            return alderich_lore_artifacts[i].name;
        }
    }
    return "Unknown";
}

const char *alderich_lore_faction_name(const char *id) {
    int32_t i;
    for (i = 0; i < ALDERICH_LORE_FACTIONS_COUNT; ++i) {
        if (id_is(alderich_lore_factions[i].id, id)) {
            return alderich_lore_factions[i].name;
        }
    }
    return "Unknown";
}

const char *alderich_lore_monster_name_or(const char *id, const char *fallback) {
    int32_t i;
    for (i = 0; i < ALDERICH_LORE_MONSTERS_COUNT; ++i) {
        if (id_is(alderich_lore_monsters[i].id, id)) {
            return alderich_lore_monsters[i].name;
        }
    }
    return fallback;
}
