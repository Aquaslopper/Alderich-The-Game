/* Interactive overworld gates and roaming road encounters (Step 2.3).
 *
 * All coordinates are derived from the canonical Aquaslopper/Alderich atlas
 * percentages (data/upstream/towns.json, AGENTS.md) using the same projection
 * as src/overworld.c: world = (atlas - 50) * 16.
 *
 * Gullhaven is a Far Shore tidewater port of Erathor (L(17,50), W(237,60),
 * Grid(59,17) in data/upstream/AGENTS.md), across the Western Sea from
 * Stormhaven (Alderich L(26,57), W(56,67)).  Its gate on this realm's
 * overworld therefore stands at the Grey Gull berth on the Stormreach coast,
 * atlas (22, 57) -- the westernmost dry road tile on the Stormhaven road --
 * where the crossing to Gullhaven begins.
 *
 * Static tables only: no floats, no heap, no division in the per-frame paths. */

#include <stddef.h>
#include <string.h>
#include "portals.h"
#include "overworld.h"

#define OW_ATLAS_SCALE ALD_OW_ATLAS_SCALE
#define GATE_WX(ax) (((ax) - 50) * OW_ATLAS_SCALE)
#define GATE_WZ(az) (((az) - 50) * OW_ATLAS_SCALE)

static const AldPortal portals[] = {
    {
        "alderhelm", "ALDERHELM", "ALDERHELM - OUTER GATE", "HOLLOW SENTINEL",
        47, 46, GATE_WX(47), GATE_WZ(46),
        { 24, 27, 35 }, { 128, 128, 128 }, 100, 12, 5120,
        { 255, 208, 110 }
    },
    {
        "hearthcross", "HEARTHCROSS", "HEARTHCROSS - KING'S ROAD", "ROAD WARDEN",
        45, 53, GATE_WX(45), GATE_WZ(53),
        { 32, 26, 23 }, { 158, 140, 118 }, 95, 13, 5400,
        { 255, 174, 84 }
    },
    {
        "gullhaven", "GULLHAVEN", "GULLHAVEN - GREY GULL BERTH", "DROWNED REAVER",
        22, 57, GATE_WX(22), GATE_WZ(57),
        { 20, 30, 36 }, { 106, 150, 144 }, 110, 14, 5500,
        { 132, 220, 208 }
    },
    {
        "velmora", "VELMORA", "VELMORA - MOURNSTONE VAULT", "GREY WIGHT",
        42, 86, GATE_WX(42), GATE_WZ(86),
        { 34, 22, 25 }, { 156, 110, 114 }, 140, 17, 5700,
        { 226, 112, 92 }
    }
};
#define PORTAL_COUNT (int32_t)(sizeof(portals) / sizeof(portals[0]))

/* Road midpoints from overworld.c's canonical road network, snapped to whole
 * atlas percentages.  Each Wraith is a 7 HD undead from monsters.json. */
static const AldEncounter encounters[] = {
    { "ASH WRAITH", "KING'S ROAD - ASH WRAITH",
      46, 50, GATE_WX(46), GATE_WZ(50), 12, 32, 0,
      { 24, 27, 35 }, { 104, 132, 164 }, 62, 10, 4800 },
    { "ASH WRAITH", "KING'S ROAD - ASH WRAITH",
      44, 56, GATE_WX(44), GATE_WZ(56), 8, 36, 128,
      { 24, 27, 35 }, { 104, 132, 164 }, 66, 11, 4900 },
    { "SILVERFLOW WRAITH", "SILVERFLOW ROAD - WRAITH",
      47, 64, GATE_WX(47), GATE_WZ(64), 20, 28, 256,
      { 22, 28, 36 }, { 108, 138, 168 }, 70, 11, 5000 },
    { "BARROW WRAITH", "BARROW ROAD - WRAITH",
      50, 74, GATE_WX(50), GATE_WZ(74), 10, 36, 64,
      { 28, 26, 28 }, { 122, 122, 148 }, 76, 12, 5100 },
    { "MOURNLAND WRAITH", "LAST ROAD - MOURNLAND WRAITH",
      46, 82, GATE_WX(46), GATE_WZ(82), 28, 20, 192,
      { 34, 22, 25 }, { 150, 112, 120 }, 84, 14, 5300 },
    { "COAST WRAITH", "STORMREACH ROAD - WRAITH",
      35, 58, GATE_WX(35), GATE_WZ(58), 36, 10, 320,
      { 20, 28, 34 }, { 104, 140, 148 }, 68, 11, 5000 },
    { "THORN WRAITH", "THORNWOOD ROAD - WRAITH",
      76, 50, GATE_WX(76), GATE_WZ(50), 24, 24, 416,
      { 22, 30, 28 }, { 112, 142, 126 }, 74, 12, 5150 },
    { "LAKESIDE WRAITH", "LAMP ROAD - WRAITH",
      53, 36, GATE_WX(53), GATE_WZ(36), 36, 24, 480,
      { 24, 30, 38 }, { 112, 132, 168 }, 64, 10, 4850 }
};
#define ENCOUNTER_COUNT (int32_t)(sizeof(encounters) / sizeof(encounters[0]))

/* Cooldown in frames for each road encounter; set when a wraith pulls the
 * knight into a local battle so stepping back out never re-triggers it. */
static uint16_t encounter_cooldown[ENCOUNTER_COUNT];

int32_t portal_count(void) {
    return PORTAL_COUNT;
}

const AldPortal *portal_at_index(int32_t index) {
    if (index < 0 || index >= PORTAL_COUNT) {
        return NULL;
    }
    return &portals[index];
}

const AldPortal *portal_by_id(const char *id) {
    int32_t i;
    if (id == NULL) {
        return NULL;
    }
    for (i = 0; i < PORTAL_COUNT; ++i) {
        if (strcmp(portals[i].id, id) == 0) {
            return &portals[i];
        }
    }
    return NULL;
}

const AldPortal *portal_at_atlas(int32_t atlas_x, int32_t atlas_y) {
    int32_t i;
    for (i = 0; i < PORTAL_COUNT; ++i) {
        if (portals[i].atlas_x == atlas_x && portals[i].atlas_y == atlas_y) {
            return &portals[i];
        }
    }
    return NULL;
}

int32_t portal_nearest(int32_t x_fixed, int32_t z_fixed,
                       int32_t max_radius_fixed) {
    int64_t best_d2 = (int64_t)max_radius_fixed * max_radius_fixed;
    int32_t best = -1;
    int32_t i;

    if (max_radius_fixed <= 0) {
        return -1;
    }
    for (i = 0; i < PORTAL_COUNT; ++i) {
        int64_t dx = (int64_t)x_fixed - ALD_FX(portals[i].world_x);
        int64_t dz = (int64_t)z_fixed - ALD_FX(portals[i].world_z);
        int64_t d2 = dx * dx + dz * dz;
        if (d2 < best_d2) {
            best_d2 = d2;
            best = i;
        }
    }
    return best;
}

int32_t encounter_count(void) {
    return ENCOUNTER_COUNT;
}

const AldEncounter *encounter_at_index(int32_t index) {
    if (index < 0 || index >= ENCOUNTER_COUNT) {
        return NULL;
    }
    return &encounters[index];
}

/* Triangle-wave patrol in [-patrol, +patrol]: period 512 frames (8.5 s),
 * no sine/cosine and no division. */
void encounter_position(const AldEncounter *encounter, int32_t frame,
                        int32_t *x_fixed, int32_t *z_fixed) {
    int32_t t = (frame + encounter->phase) & 511;
    if (t > 256) {
        t = 512 - t;
    }
    t -= 128;
    if (x_fixed != NULL) {
        *x_fixed = ALD_FX(encounter->world_x) +
            ((t * encounter->patrol_x) >> 7);
    }
    if (z_fixed != NULL) {
        *z_fixed = ALD_FX(encounter->world_z) +
            ((t * encounter->patrol_z) >> 7);
    }
}

int32_t encounter_nearest(int32_t x_fixed, int32_t z_fixed,
                          int32_t max_radius_fixed, int32_t frame) {
    int64_t limit = (int64_t)max_radius_fixed * max_radius_fixed;
    int32_t best = -1;
    int64_t best_d2 = limit;
    int32_t i;

    if (max_radius_fixed <= 0) {
        return -1;
    }
    for (i = 0; i < ENCOUNTER_COUNT; ++i) {
        int32_t ex;
        int32_t ez;
        int64_t dx;
        int64_t dz;
        int64_t d2;

        if (encounter_cooldown[i] > 0) {
            continue;
        }
        encounter_position(&encounters[i], frame, &ex, &ez);
        dx = (int64_t)x_fixed - ex;
        dz = (int64_t)z_fixed - ez;
        d2 = dx * dx + dz * dz;
        if (d2 < best_d2) {
            best_d2 = d2;
            best = i;
        }
    }
    return best;
}

void encounter_suppress(int32_t index, int32_t frames) {
    if (index >= 0 && index < ENCOUNTER_COUNT) {
        encounter_cooldown[index] = (uint16_t)frames;
    }
}

int32_t encounter_suppressed(int32_t index) {
    if (index < 0 || index >= ENCOUNTER_COUNT) {
        return 0;
    }
    return encounter_cooldown[index] > 0 ? 1 : 0;
}

void encounter_tick(void) {
    int32_t i;
    for (i = 0; i < ENCOUNTER_COUNT; ++i) {
        if (encounter_cooldown[i] > 0) {
            --encounter_cooldown[i];
        }
    }
}
