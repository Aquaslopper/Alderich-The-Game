/* The Alderich overworld: faithful integer conversion of the authored Three.js
 * overworld in testbuild/src/game/buildOverworld.ts.  See overworld.h for the
 * uniform ALD_TB_SCALE mapping between benchmark units and PS1 world units.
 *
 * Nothing in this file touches the GPU; render.c owns all drawing.  Every
 * table is static storage and every computation is integer. */

#include <string.h>
#include <psxpad.h>
#include "overworld.h"
#include "world_atlas.h"
#include "ald_math.h"

/* Player movement on the overworld: the same "heavy gothic stride" feel as
 * the courtyard (2.25 units per frame). */
#define OW_PLAYER_SPEED 9216            /* 9216/4096 = 2.25 world units/frame */
#define OW_TURN_RATE 48
#define OW_CAMERA_DISTANCE 360
#define OW_CAMERA_HEIGHT 160
#define OW_CAMERA_TARGET_HEIGHT 70
#define OW_PITCH_MIN (-20)
#define OW_PITCH_MAX 220
#define OW_PITCH_DEFAULT 46

/* Benchmark coordinates are held in 1/1024 of a benchmark world unit so the
 * source's decimal constants translate exactly without floating point. */
#define TB_ONE 1024

static int32_t tb_floor_div(int32_t a, int32_t b) {
    int32_t q = a / b;
    if (a < 0 && q * b != a) {
        --q;
    }
    return q;
}

static uint32_t isqrt64(uint64_t value) {
    uint64_t x = value;
    uint64_t y = (x + 1) >> 1;
    while (y < x) {
        x = y;
        y = (x + value / x) >> 1;
    }
    return (uint32_t)x;
}

/* ------------------------------------------------------------------------ */
/* Integer value noise (exact port of buildOverworld.ts noiseHash/valueNoise) */
/* ------------------------------------------------------------------------ */

static uint32_t noise_hash(int32_t x, int32_t y, int32_t seed) {
    uint32_t h = (uint32_t)x * 374761393u +
                 (uint32_t)y * 668265263u +
                 (uint32_t)seed * 2246822519u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h ^= h >> 16;
    return h & 1023u;                   /* 0..1023 */
}

/* x, z in 1/1024 benchmark units; cell in benchmark units; result is 16x the
 * 0..1023 benchmark valueNoise (1/16 of a noise unit) so the source's
 * Math.floor(noise * k / 1024) octaves match exactly without floating point. */
static int32_t value_noise_tb(int32_t x, int32_t z, int32_t cell, int32_t seed) {
    int32_t fx = tb_floor_div(x, cell * TB_ONE);
    int32_t fz = tb_floor_div(z, cell * TB_ONE);
    int32_t tx16 = (int32_t)(((int64_t)(x - fx * cell * TB_ONE) * 16) / cell);
    int32_t tz16 = (int32_t)(((int64_t)(z - fz * cell * TB_ONE) * 16) / cell);
    int32_t sx = (int32_t)(((int64_t)tx16 * tx16 * (24576 - tx16)) >> 27);
    int32_t sz = (int32_t)(((int64_t)tz16 * tz16 * (24576 - tz16)) >> 27);
    int32_t a = (int32_t)noise_hash(fx, fz, seed);
    int32_t b = (int32_t)noise_hash(fx + 1, fz, seed);
    int32_t c = (int32_t)noise_hash(fx, fz + 1, seed);
    int32_t d = (int32_t)noise_hash(fx + 1, fz + 1, seed);
    int32_t top = (a << 4) + (((b - a) * sx) >> 10);
    int32_t bot = (c << 4) + (((d - c) * sx) >> 10);
    return top + (((bot - top) * sz) >> 14);
}

/* ------------------------------------------------------------------------ */
/* Terrain height: direct translation of buildOverworld.ts overworldHeight()  */
/* ------------------------------------------------------------------------ */

typedef struct {
    int32_t ax;
    int32_t az;
    int32_t height;
    int32_t radius;                     /* atlas points */
} OwAnchor;

static const OwAnchor OW_ANCHORS[] = {
    { 71, 24, 34, 11 },   /* Ironhold, Ashen Marches */
    { 65, 18, 25, 10 },   /* Highcrag, the Dwarf Gate */
    { 80, 44, 12, 10 },   /* Thornwatch, Thornwood */
    { 84, 54,  8,  8 },   /* Eastern Ford */
    { 47, 46,  8,  9 },   /* Alderhelm, Hill of Crowns */
    { 61, 40,-17,  8 },   /* Lake Mirrormere basin */
    { 60, 35, -4,  5 },   /* The Lamp Shore */
    { 46, 83, -3, 12 },   /* Mournlands depression */
    { 50, 79, -2,  8 }    /* Barrowgate, the Last Gate */
};
#define OW_ANCHOR_COUNT (int32_t)(sizeof(OW_ANCHORS) / sizeof(OW_ANCHORS[0]))

/* ALL_MARKERS in testbuild/src/data/lore.ts: 15 living settlements (the
 * velmora-ruin town entry is represented by the Mournstone Vault ruin) plus
 * the 7 authored ruin overrides, in atlas percentage coordinates. */
static const struct {
    int16_t ax;
    int16_t az;
} OW_PLATEAU_MARKERS[22] = {
    { 47, 46 }, { 26, 57 }, { 71, 24 }, { 80, 44 }, { 61, 40 },
    { 84, 54 }, { 60, 35 }, { 22, 63 }, { 44, 60 }, { 30, 75 },
    { 65, 18 }, { 72, 57 }, { 50, 69 }, { 50, 79 }, { 45, 53 },
    { 42, 86 }, { 75, 31 }, { 55, 64 }, { 90, 52 }, { 47, 84 },
    { 51, 42 }, { 20, 70 }
};

/* World units -> schematic atlas percentage (0..100), truncated toward
 * negative infinity for negative inputs. */
static int32_t world_to_atlas(int32_t world) {
    int32_t scaled = world + ALD_OW_HALF;      /* 0..19200 for in-map points */
    int32_t atlas = scaled / ALD_OW_ATLAS_SCALE;
    if (world < -ALD_OW_HALF) {
        atlas = 0;
    } else if (atlas > 100) {
        atlas = 100;
    }
    return atlas;
}

/* Returns overworldHeight() in 1/1024 of a benchmark world unit, for a
 * benchmark position supplied in the same units. */
int32_t overworld_tb_height(int32_t x, int32_t z) {
    int32_t ax = tb_floor_div(x, 12) + 50 * TB_ONE;
    int32_t az = tb_floor_div(z, 12) + 50 * TB_ONE;
    int32_t h;
    int32_t i;
    int32_t coast;
    uint64_t lake_d2;
    int32_t in_lake;
    int64_t plateau_d2_limit = (int64_t)46 * 46 * TB_ONE * TB_ONE;

    /* Math.floor((valueNoise((x+700)*1.2, (z+700)*1.2, 150, 17) * 12) / 1024)
     * + Math.floor((valueNoise(..., 62, 41) * 5) / 1024) + 1.8 */
    {
        int32_t nx = (int32_t)(((int64_t)(x + 700 * TB_ONE) * 6) / 5);
        int32_t nz = (int32_t)(((int64_t)(z + 700 * TB_ONE) * 6) / 5);
        int32_t n1 = value_noise_tb(nx, nz, 150, 17);
        int32_t n2 = value_noise_tb(nx, nz, 62, 41);
        h = (((n1 * 12) >> 14) + ((n2 * 5) >> 14)) * TB_ONE + 1843;
    }

    /* Nine canonical region anchors: h += height * (r2 - d2) / r2 * 0.42 */
    for (i = 0; i < OW_ANCHOR_COUNT; ++i) {
        int64_t dx = (int64_t)ax - (int64_t)OW_ANCHORS[i].ax * TB_ONE;
        int64_t dz = (int64_t)az - (int64_t)OW_ANCHORS[i].az * TB_ONE;
        int64_t d2 = dx * dx + dz * dz;
        int64_t r2 = (int64_t)OW_ANCHORS[i].radius * OW_ANCHORS[i].radius *
                     TB_ONE * TB_ONE;
        if (d2 < r2) {
            h += (int32_t)(((int64_t)OW_ANCHORS[i].height * TB_ONE * 42 *
                            (r2 - d2)) / (r2 * 100));
        }
    }

    /* Sea of Storms coast ramp around x = -372, wobbling +/-22 units. */
    {
        int32_t cn = value_noise_tb(
            (int32_t)(((int64_t)x * 3) / 10) + 900 * TB_ONE,
            (int32_t)(((int64_t)z * 3) / 10) + 900 * TB_ONE, 80, 77);
        int64_t ldx = (int64_t)ax - 61 * TB_ONE;
        int64_t ldz = (int64_t)az - 40 * TB_ONE;
        lake_d2 = ldx * ldx + ldz * ldz;
        in_lake = lake_d2 < (int64_t)38 * TB_ONE * TB_ONE;
        coast = -372 * TB_ONE +
            (int32_t)(((int64_t)(cn - 512 * 16) * 44) >> 4);
        if (x < coast) {
            h -= (int32_t)(((int64_t)(coast - x) * 34) / 100);
        }
        if (!in_lake && x >= coast && h < 2 * TB_ONE) {
            h = 2 * TB_ONE;
        }
        if (in_lake) {
            int32_t ld = (int32_t)isqrt64(lake_d2);  /* 1/1024 atlas points */
            if (ld < (int32_t)(4.5 * TB_ONE)) {
                int32_t cap = -5632 + (ld * 40) / 100;  /* -5.5 + ld * 0.4 */
                if (h > cap) {
                    h = cap;
                }
            }
        }
    }

    /* Town & ruin flat buildable plateaus (max(h, 3.4) within 46 units). */
    for (i = 0; i < 22; ++i) {
        int32_t mx = (OW_PLATEAU_MARKERS[i].ax - 50) * 12 * TB_ONE;
        int32_t mz = (OW_PLATEAU_MARKERS[i].az - 50) * 12 * TB_ONE;
        int64_t dx = (int64_t)x - mx;
        int64_t dz = (int64_t)z - mz;
        int64_t d2 = dx * dx + dz * dz;
        if (d2 < plateau_d2_limit) {
            int32_t d = (int32_t)isqrt64((uint64_t)d2);
            int32_t blend = d < 22 * TB_ONE ? TB_ONE :
                TB_ONE - (d - 22 * TB_ONE) / 24;
            int32_t target = h > 3482 ? h : 3482;   /* 3.4 */
            if (blend < 0) {
                blend = 0;
            }
            h += (((target - h) * blend) >> 10);
        }
    }
    return h;
}

/* PS1 1.19.12 position -> benchmark height in 1/1024 benchmark units. */
int32_t overworld_tb_height_at(int32_t x_fixed, int32_t z_fixed) {
    int32_t x = (int32_t)(((int64_t)ALD_TO_UNITS(x_fixed) * TB_ONE) /
                          ALD_TB_SCALE);
    int32_t z = (int32_t)(((int64_t)ALD_TO_UNITS(z_fixed) * TB_ONE) /
                          ALD_TB_SCALE);
    return overworld_tb_height(x, z);
}

/* ------------------------------------------------------------------------ */
/* Road network: 17 canonical links + 7 off-road ruin trails                */
/* ------------------------------------------------------------------------ */

typedef struct {
    const char *from_id;
    const char *to_id;
} OwRoad;

static const OwRoad OW_ROADS[] = {
    { "alderhelm", "hearthcross" },
    { "hearthcross", "ravensbridge" },
    { "ravensbridge", "silverford" },
    { "silverford", "barrowgate" },
    { "barrowgate", "velmora-ruin" },
    { "ravensbridge", "stormhaven" },
    { "stormhaven", "hollow-quay" },
    { "hollow-quay", "saltmere" },
    { "stormhaven", "saltmere" },
    { "hearthcross", "thornhollow" },
    { "thornhollow", "thornwatch" },
    { "thornhollow", "eastern-ford" },
    { "alderhelm", "lamp-shore" },
    { "lamp-shore", "mirrormere" },
    { "mirrormere", "silverford" },
    { "alderhelm", "highcrag" },
    { "highcrag", "ironhold" }
};
#define OW_ROAD_COUNT (int32_t)(sizeof(OW_ROADS) / sizeof(OW_ROADS[0]))

/* Extra off-road ruin trails from testbuild/src/data/lore.ts, in atlas
 * percentages, so every canonical ruin has a visible approach path. */
static const struct {
    int16_t ax;
    int16_t az;
    int16_t bx;
    int16_t bz;
} OW_TRAILS[] = {
    { 71, 24, 75, 31 },   /* Ironhold -> Embervein Deep Seal */
    { 50, 69, 55, 64 },   /* Silverford -> Sunken Bell Depths */
    { 84, 54, 90, 52 },   /* Eastern Ford -> Eastern Ford ruin */
    { 50, 79, 47, 84 },   /* Barrowgate -> Last Gate Barrows */
    { 47, 46, 51, 42 },   /* Alderhelm -> Spire Third Drawer */
    { 22, 63, 20, 70 },   /* Hollow Quay -> Crewless Berth */
    { 47, 84, 42, 86 }    /* Last Gate -> Velmora Mournstone Vault */
};
#define OW_TRAIL_COUNT (int32_t)(sizeof(OW_TRAILS) / sizeof(OW_TRAILS[0]))

typedef struct {
    int32_t x;                          /* benchmark units, 1/1024 */
    int32_t z;
} OwPoint;

static OwPoint road_points[(OW_ROAD_COUNT + OW_TRAIL_COUNT) * 2];
static int32_t road_count;

static void resolve_roads(void) {
    int32_t i;

    road_count = 0;
    for (i = 0; i < OW_ROAD_COUNT; ++i) {
        const AlderichWorldSettlement *a =
            alderich_world_settlement_by_id(OW_ROADS[i].from_id);
        const AlderichWorldSettlement *b =
            alderich_world_settlement_by_id(OW_ROADS[i].to_id);
        if (a == NULL || b == NULL) {
            continue;
        }
        road_points[road_count * 2].x =
            (a->atlas_x - 50) * 12 * TB_ONE;
        road_points[road_count * 2].z =
            (a->atlas_y - 50) * 12 * TB_ONE;
        road_points[road_count * 2 + 1].x =
            (b->atlas_x - 50) * 12 * TB_ONE;
        road_points[road_count * 2 + 1].z =
            (b->atlas_y - 50) * 12 * TB_ONE;
        ++road_count;
    }
    for (i = 0; i < OW_TRAIL_COUNT; ++i) {
        road_points[road_count * 2].x =
            (OW_TRAILS[i].ax - 50) * 12 * TB_ONE;
        road_points[road_count * 2].z =
            (OW_TRAILS[i].az - 50) * 12 * TB_ONE;
        road_points[road_count * 2 + 1].x =
            (OW_TRAILS[i].bx - 50) * 12 * TB_ONE;
        road_points[road_count * 2 + 1].z =
            (OW_TRAILS[i].bz - 50) * 12 * TB_ONE;
        ++road_count;
    }
}

/* Squared distance from point P to segment AB, in 1/1024 benchmark units
 * squared.  int64 intermediates keep every road segment exact. */
static int64_t dist_sq_to_segment(
    int64_t px, int64_t pz, int64_t ax, int64_t az, int64_t bx, int64_t bz
) {
    int64_t abx = bx - ax;
    int64_t abz = bz - az;
    int64_t apx = px - ax;
    int64_t apz = pz - az;
    int64_t length_sq = abx * abx + abz * abz;
    int64_t t_num;
    int64_t cx;
    int64_t cz;

    if (length_sq == 0) {
        return apx * apx + apz * apz;
    }
    t_num = apx * abx + apz * abz;
    if (t_num <= 0) {
        return apx * apx + apz * apz;
    }
    if (t_num >= length_sq) {
        int64_t dx = px - bx;
        int64_t dz = pz - bz;
        return dx * dx + dz * dz;
    }
    cx = ax + (t_num * abx) / length_sq;
    cz = az + (t_num * abz) / length_sq;
    {
        int64_t dx = px - cx;
        int64_t dz = pz - cz;
        return dx * dx + dz * dz;
    }
}

/* Distance to the nearest road in 1/1024 benchmark units (TB_ONE * 99999
 * when far from every segment, matching testbuild's sentinel). */
static int64_t road_distance_sq_tb(int64_t px, int64_t pz) {
    int64_t best = (int64_t)99999 * 99999 * TB_ONE * TB_ONE;
    int32_t i;

    for (i = 0; i < road_count; ++i) {
        const OwPoint *a = &road_points[i * 2];
        const OwPoint *b = &road_points[i * 2 + 1];
        int64_t d2 = dist_sq_to_segment(px, pz, a->x, a->z, b->x, b->z);
        if (d2 < best) {
            best = d2;
        }
    }
    return best;
}

int32_t overworld_tb_road_distance(int32_t x_fixed, int32_t z_fixed) {
    int32_t x = (int32_t)(((int64_t)ALD_TO_UNITS(x_fixed) * TB_ONE) /
                          ALD_TB_SCALE);
    int32_t z = (int32_t)(((int64_t)ALD_TO_UNITS(z_fixed) * TB_ONE) /
                          ALD_TB_SCALE);
    return (int32_t)isqrt64((uint64_t)road_distance_sq_tb(x, z));
}

static int32_t tile_has_road_tb(int64_t px, int64_t pz) {
    /* ROAD_HALF = 5.2 benchmark units. */
    return road_distance_sq_tb(px, pz) < (int64_t)5325 * 5325;
}

/* ------------------------------------------------------------------------ */
/* Static baked tables                                                      */
/* ------------------------------------------------------------------------ */

static int16_t ow_heights[ALD_OW_GRID_N * ALD_OW_GRID_N];
static int32_t ow_tb_heights[ALD_OW_GRID_N * ALD_OW_GRID_N];
static uint8_t ow_tile_biome[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_tile_col[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_tile_row[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_tile_shade[ALD_OW_TILE_N * ALD_OW_TILE_N];
static AldOverworldMarker ow_markers[ALD_OW_MARKER_COUNT];
static int32_t ow_baked;

static int32_t grid_index(int32_t i, int32_t j) {
    return j * ALD_OW_GRID_N + i;
}

static int32_t tile_index(int32_t i, int32_t j) {
    return j * ALD_OW_TILE_N + i;
}

/* Biome classification: exact thresholds of buildOverworld.ts biomeAt(). */
static void classify_tile(int32_t i, int32_t j, int64_t cx, int64_t cz,
                          int32_t h) {
    int32_t index = tile_index(i, j);
    int32_t ax = (int32_t)(cx / 12) + 50 * TB_ONE;  /* 1/1024 atlas points */
    int32_t az = (int32_t)(cz / 12) + 50 * TB_ONE;
    uint32_t variant = noise_hash(i * 2 + 1, j * 2 + 1, 91);
    int32_t biome;

    if (h < -4608) {                        /* -4.5 */
        biome = ALD_OW_BIOME_WATER_DEEP;
    } else if (h < 256) {                   /* 0.25 */
        biome = ALD_OW_BIOME_WATER_SHALLOW;
    } else if (h < 1843) {                  /* 1.8 */
        biome = ALD_OW_BIOME_SHORE;
    } else if (az > 75264) {                /* atlas z > 73.5 */
        biome = (variant & 3) == 0 ? ALD_OW_BIOME_ASH_BONE :
                                     ALD_OW_BIOME_ASH;
    } else if (ax > 58368 && az < 32768) {  /* atlas x > 57, z < 32 */
        biome = h > 28672 ? ALD_OW_BIOME_ROCK_SNOW : ALD_OW_BIOME_ROCK;
    } else if (ax > 70656 && az > 33792 && az < 64512) {
        biome = ALD_OW_BIOME_FOREST;
    } else {
        biome = ALD_OW_BIOME_GRASS;
    }

    if (biome != ALD_OW_BIOME_WATER_DEEP &&
        biome != ALD_OW_BIOME_WATER_SHALLOW &&
        biome != ALD_OW_BIOME_SHORE &&
        tile_has_road_tb(cx, cz)) {
        if (az > 73728) {                   /* atlas z > 72 */
            biome = (variant & 1) ? ALD_OW_BIOME_ROAD_MOSS_WORN :
                                    ALD_OW_BIOME_ROAD_MOSS;
        } else {
            biome = (variant & 3) == 0 ? ALD_OW_BIOME_ROAD_WORN :
                                         ALD_OW_BIOME_ROAD;
        }
    }

    /* waterShallow touching land at +/-8 benchmark units becomes surf foam. */
    if (biome == ALD_OW_BIOME_WATER_SHALLOW) {
        int32_t near_land =
            overworld_tb_height((int32_t)cx + 8 * TB_ONE, (int32_t)cz) >= 307 ||
            overworld_tb_height((int32_t)cx - 8 * TB_ONE, (int32_t)cz) >= 307 ||
            overworld_tb_height((int32_t)cx, (int32_t)cz + 8 * TB_ONE) >= 307 ||
            overworld_tb_height((int32_t)cx, (int32_t)cz - 8 * TB_ONE) >= 307;
        if (near_land) {
            biome = ALD_OW_BIOME_WATER_FOAM;
        }
    }
    ow_tile_biome[index] = (uint8_t)biome;
}

/* Maps a biome to its cell inside the overworld terrain atlas
 * (src/generated/overworld_atlas.h): 4x4 cells of 64x64. */
static void biome_to_cell(int32_t biome, uint32_t variant,
                          uint8_t *col, uint8_t *row) {
    switch (biome) {
        case ALD_OW_BIOME_GRASS:          *col = (variant & 1) ? 1 : 0; *row = 0; break;
        case ALD_OW_BIOME_FOREST:         *col = (variant & 1) ? 3 : 2; *row = 0; break;
        case ALD_OW_BIOME_WATER_DEEP:     *col = 0; *row = 1; break;
        case ALD_OW_BIOME_WATER_SHALLOW:  *col = 1; *row = 1; break;
        case ALD_OW_BIOME_WATER_FOAM:     *col = 2; *row = 1; break;
        case ALD_OW_BIOME_SHORE:          *col = 3; *row = 1; break;
        case ALD_OW_BIOME_ROAD:           *col = 0; *row = 2; break;
        case ALD_OW_BIOME_ROAD_WORN:      *col = 1; *row = 2; break;
        case ALD_OW_BIOME_ROAD_MOSS:      *col = 2; *row = 2; break;
        case ALD_OW_BIOME_ROAD_MOSS_WORN: *col = 3; *row = 2; break;
        case ALD_OW_BIOME_ROCK:           *col = (variant & 1) ? 1 : 0; *row = 3; break;
        case ALD_OW_BIOME_ROCK_SNOW:      *col = 1; *row = 3; break;
        case ALD_OW_BIOME_ASH:            *col = (variant & 3) ? 2 : 3; *row = 3; break;
        case ALD_OW_BIOME_ASH_BONE:       *col = 3; *row = 3; break;
        default:                          *col = 0; *row = 0; break;
    }
}

static int kind_is_tower(const char *kind) {
    return strcmp(kind, "capital") == 0 ||
           strcmp(kind, "stronghold") == 0 ||
           strcmp(kind, "gate-town") == 0 ||
           strcmp(kind, "shrine") == 0;
}

static void bake_markers(void) {
    int32_t i;
    int32_t count = alderich_world_settlement_count();
    const struct {
        const char *ruin_id;
        int16_t atlas_x;
        int16_t atlas_y;
    } ruin_positions[ALD_OW_RUIN_COUNT] = {
        { "velmora-mournstone-vault", 42, 86 },
        { "embervein-deep-seal",      75, 31 },
        { "sunken-bell-depths",       55, 64 },
        { "eastern-ford",             90, 52 },
        { "barrowgate-last-gate",     47, 84 },
        { "spire-third-drawer",       51, 42 },
        { "hollow-quay-berth",        20, 70 }
    };

    memset(ow_markers, 0, sizeof(ow_markers));

    for (i = 0; i < count && i < ALD_OW_SETTLEMENT_COUNT; ++i) {
        const AlderichWorldSettlement *s =
            alderich_world_settlement_at_index(i);
        AldOverworldMarker *m = &ow_markers[i];
        m->atlas_x = s->atlas_x;
        m->atlas_y = s->atlas_y;
        m->world_x = (s->atlas_x - 50) * ALD_OW_ATLAS_SCALE;
        m->world_z = (s->atlas_y - 50) * ALD_OW_ATLAS_SCALE;
        m->icon = kind_is_tower(s->kind) ? ALD_OW_ICON_TOWER :
                                           ALD_OW_ICON_VILLAGE;
        m->name = s->name;
        m->region = s->region;
    }
    for (i = 0; i < alderich_world_ruin_count() &&
         i < ALD_OW_RUIN_COUNT; ++i) {
        const AlderichWorldRuin *ruin = alderich_world_ruin_at_index(i);
        AldOverworldMarker *m =
            &ow_markers[ALD_OW_SETTLEMENT_COUNT + i];
        int32_t k;
        int16_t ax = ruin_positions[i].atlas_x;
        int16_t az = ruin_positions[i].atlas_y;
        for (k = 0; k < ALD_OW_RUIN_COUNT; ++k) {
            if (strcmp(ruin->id, ruin_positions[k].ruin_id) == 0) {
                ax = ruin_positions[k].atlas_x;
                az = ruin_positions[k].atlas_y;
                break;
            }
        }
        m->atlas_x = ax;
        m->atlas_y = az;
        m->world_x = (ax - 50) * ALD_OW_ATLAS_SCALE;
        m->world_z = (az - 50) * ALD_OW_ATLAS_SCALE;
        m->icon = ALD_OW_ICON_RUIN;
        m->name = ruin->name;
        m->region = ruin->region;
    }
}

static void bake_tile_shades(void) {
    int32_t i;
    int32_t j;
    static const int32_t shade_mul[ALD_OW_BIOME_ASH_BONE + 1] = {
        1024, 972, 1178, 1178, 1208, 1126, 1106, 1106, 1024, 1024,
        1024, 1382, 1229, 1229
    };

    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            const int32_t g00 = grid_index(i, j);
            const int32_t g10 = grid_index(i + 1, j);
            const int32_t g01 = grid_index(i, j + 1);
            const int32_t g11 = grid_index(i + 1, j + 1);
            /* sh = clamp(0.95 + (hW - hE) * 0.03, 0.7, 1.2) * shadeMul */
            int32_t hw = (ow_tb_heights[g00] + ow_tb_heights[g01]) >> 1;
            int32_t he = (ow_tb_heights[g10] + ow_tb_heights[g11]) >> 1;
            int32_t sh = 973 + (int32_t)(((int64_t)(hw - he) * 31) >> 10);
            int32_t index = tile_index(i, j);
            int32_t shade;

            if (sh < 717) {
                sh = 717;
            } else if (sh > 1229) {
                sh = 1229;
            }
            sh = (int32_t)(((int64_t)sh * shade_mul[ow_tile_biome[index]]) >> 10);
            /* The renderer's shade byte is 0..255 with 255 = no darkening;
             * 242 maps the benchmark's 1.0 shading to full brightness. */
            shade = (sh * 242) >> 10;
            if (shade < 160) {
                shade = 160;
            } else if (shade > 255) {
                shade = 255;
            }
            ow_tile_shade[index] = (uint8_t)shade;
        }
    }
}

void overworld_bake(void) {
    int32_t i;
    int32_t j;

    if (ow_baked) {
        return;
    }

    resolve_roads();

    /* Vertex heights on the 161x161 grid, in benchmark 1/1024 units and
     * scaled PS1 world units. */
    for (j = 0; j < ALD_OW_GRID_N; ++j) {
        for (i = 0; i < ALD_OW_GRID_N; ++i) {
            int32_t x = -ALD_OW_HALF + i * ALD_OW_SPACING;
            int32_t z = -ALD_OW_HALF + j * ALD_OW_SPACING;
            int32_t tb = overworld_tb_height_at(ALD_FX(x), ALD_FX(z));
            int32_t h = (int32_t)(((int64_t)tb * ALD_TB_SCALE) / TB_ONE);
            if (h > ALD_OW_HEIGHT_MAX) {
                h = ALD_OW_HEIGHT_MAX;
            } else if (h < -ALD_OW_HEIGHT_MAX) {
                h = -ALD_OW_HEIGHT_MAX;
            }
            ow_tb_heights[grid_index(i, j)] = tb;
            ow_heights[grid_index(i, j)] = (int16_t)h;
        }
    }

    /* Per-tile biome, atlas cell and shade, using the benchmark's 4-corner
     * average height at each tile centre. */
    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            int32_t cx = -ALD_OW_HALF + i * ALD_OW_SPACING +
                         ALD_OW_SPACING / 2;
            int32_t cz = -ALD_OW_HALF + j * ALD_OW_SPACING +
                         ALD_OW_SPACING / 2;
            int32_t h = (ow_tb_heights[grid_index(i, j)] +
                         ow_tb_heights[grid_index(i + 1, j)] +
                         ow_tb_heights[grid_index(i, j + 1)] +
                         ow_tb_heights[grid_index(i + 1, j + 1)]) >> 2;
            int64_t tb_x = (int64_t)cx * TB_ONE / ALD_TB_SCALE;
            int64_t tb_z = (int64_t)cz * TB_ONE / ALD_TB_SCALE;
            uint32_t variant = noise_hash(i * 2 + 1, j * 2 + 1, 91);
            int32_t index;

            classify_tile(i, j, tb_x, tb_z, h);
            index = tile_index(i, j);
            biome_to_cell(ow_tile_biome[index], variant,
                          &ow_tile_col[index], &ow_tile_row[index]);
        }
    }
    bake_tile_shades();
    bake_markers();
    ow_baked = 1;
}

const int16_t *overworld_heights(void) {
    return ow_heights;
}

const uint8_t *overworld_tile_biome(void) {
    return ow_tile_biome;
}

const uint8_t *overworld_tile_cell_col(void) {
    return ow_tile_col;
}

const uint8_t *overworld_tile_cell_row(void) {
    return ow_tile_row;
}

const uint8_t *overworld_tile_shade(void) {
    return ow_tile_shade;
}

const AldOverworldMarker *overworld_markers(void) {
    return ow_markers;
}

int32_t overworld_height_at(int32_t x_fixed, int32_t z_fixed) {
    int32_t x = ALD_TO_UNITS(x_fixed);
    int32_t z = ALD_TO_UNITS(z_fixed);
    int32_t fi = tb_floor_div(x + ALD_OW_HALF, ALD_OW_SPACING);
    int32_t fj = tb_floor_div(z + ALD_OW_HALF, ALD_OW_SPACING);
    int32_t tx = x + ALD_OW_HALF - fi * ALD_OW_SPACING;
    int32_t tz = z + ALD_OW_HALF - fj * ALD_OW_SPACING;
    int32_t i = ald_clamp(fi, 0, ALD_OW_TILE_N - 1);
    int32_t j = ald_clamp(fj, 0, ALD_OW_TILE_N - 1);
    int32_t h00;
    int32_t h10;
    int32_t h01;
    int32_t h11;
    int32_t top;
    int32_t bot;

    if (i < ALD_OW_TILE_N - 1 && fi >= 0) {
        tx = (((int64_t)tx << 12) + ALD_OW_SPACING / 2) / ALD_OW_SPACING;
    } else {
        tx = 0;
    }
    if (j < ALD_OW_TILE_N - 1 && fj >= 0) {
        tz = (((int64_t)tz << 12) + ALD_OW_SPACING / 2) / ALD_OW_SPACING;
    } else {
        tz = 0;
    }
    h00 = ow_heights[grid_index(i, j)];
    h10 = ow_heights[grid_index(i + 1, j)];
    h01 = ow_heights[grid_index(i, j + 1)];
    h11 = ow_heights[grid_index(i + 1, j + 1)];
    top = h00 + (((h10 - h00) * tx) >> 12);
    bot = h01 + (((h11 - h01) * tx) >> 12);
    return top + (((bot - top) * tz) >> 12);
}

void overworld_atlas_of(int32_t x_fixed, int32_t z_fixed,
                        int32_t *atlas_x, int32_t *atlas_y) {
    int32_t ax = world_to_atlas(ALD_TO_UNITS(x_fixed));
    int32_t az = world_to_atlas(ALD_TO_UNITS(z_fixed));
    if (atlas_x != NULL) {
        *atlas_x = ax;
    }
    if (atlas_y != NULL) {
        *atlas_y = az;
    }
}

const char *overworld_region_near(int32_t x_fixed, int32_t z_fixed) {
    int32_t best = -1;
    int64_t best_d2 = 0x7FFFFFFFFFFFFFLL;
    int32_t i;

    for (i = 0; i < alderich_world_settlement_count(); ++i) {
        const AlderichWorldSettlement *s =
            alderich_world_settlement_at_index(i);
        int64_t sx = ALD_FX((s->atlas_x - 50) * ALD_OW_ATLAS_SCALE);
        int64_t sz = ALD_FX((s->atlas_y - 50) * ALD_OW_ATLAS_SCALE);
        int64_t dx = (int64_t)x_fixed - sx;
        int64_t dz = (int64_t)z_fixed - sz;
        int64_t d2 = dx * dx + dz * dz;
        if (best < 0 || d2 < best_d2) {
            best_d2 = d2;
            best = i;
        }
    }
    if (best < 0) {
        return "THE REALM";
    }
    return alderich_world_settlement_at_index(best)->region;
}

/* ------------------------------------------------------------------------ */
/* Zone enter + per-frame simulation                                        */
/* ------------------------------------------------------------------------ */

void overworld_enter(AldGame *game) {
    const AlderichWorldSettlement *alderhelm =
        alderich_world_settlement_by_id("alderhelm");
    int32_t ax = alderhelm != NULL ? alderhelm->atlas_x : 47;
    int32_t az = alderhelm != NULL ? alderhelm->atlas_y : 46;

    game->zone = ALD_ZONE_OVERWORLD;
    game->lock_on = 0;
    game->hitstop = 0;
    game->buffered_pressed = 0;
    game->status = ALD_STATUS_NONE;
    game->status_time = 0;
    game->status_total = 0;
    game->frame = 0;
    game->player_moving = 0;
    game->map_open = 0;

    memset(&game->player, 0, sizeof(game->player));
    game->player.position.x = ALD_FX((ax - 50) * ALD_OW_ATLAS_SCALE);
    game->player.position.z = ALD_FX(((az + 3) - 50) * ALD_OW_ATLAS_SCALE);
    game->player.position.y =
        ALD_FX(-overworld_height_at(game->player.position.x,
                                    game->player.position.z));
    game->player.facing = ALD_ANGLE_HALF;      /* north, toward the Hill */
    game->player.health = 100;
    game->player.max_health = 100;
    game->player.stamina = 100;
    game->player.max_stamina = 100;
    game->player.state = ALD_ACTOR_IDLE;

    /* The Hollow Sentinel is not on the overworld; park him as defeated so
     * the render path never sees him. */
    memset(&game->enemy, 0, sizeof(game->enemy));
    game->enemy.state = ALD_ACTOR_DEAD;
    game->enemy.state_time = 0;
    game->enemy.health = 0;
    game->enemy.max_health = 100;

    game->camera_yaw = ALD_ANGLE_HALF;
    game->camera_pitch = OW_PITCH_DEFAULT;
    game->camera_distance = OW_CAMERA_DISTANCE;

    /* Camera directly behind the player, south of him, looking north. */
    {
        int32_t sine = isin(game->camera_yaw);
        int32_t cosine = icos(game->camera_yaw);
        game->camera_eye.x = ald_clamp(
            game->player.position.x - sine * game->camera_distance,
            -ALD_FX(ALD_OW_CAMERA_LIMIT), ALD_FX(ALD_OW_CAMERA_LIMIT));
        game->camera_eye.z = ald_clamp(
            game->player.position.z - cosine * game->camera_distance,
            -ALD_FX(ALD_OW_CAMERA_LIMIT), ALD_FX(ALD_OW_CAMERA_LIMIT));
        game->camera_eye.y = game->player.position.y -
            ALD_FX(OW_CAMERA_HEIGHT + game->camera_pitch);
        game->camera_target.x = game->player.position.x;
        game->camera_target.z = game->player.position.z;
        game->camera_target.y = game->player.position.y -
            ALD_FX(OW_CAMERA_TARGET_HEIGHT);
    }
}

/* Camera-relative movement direction from the input vector, in stick units.
 * Mirror of camera_movement() in game.c, kept local to the zone. */
static void ow_camera_movement(
    const AldGame *game, const AldInput *input, int32_t *dx, int32_t *dz
) {
    int32_t ix = input->move_x;
    int32_t iy = input->move_y;
    int32_t forward;
    int32_t sine = isin(game->camera_yaw);
    int32_t cosine = icos(game->camera_yaw);

    if (ald_abs(ix) < 24) {
        ix = 0;
    }
    if (ald_abs(iy) < 24) {
        iy = 0;
    }
    forward = -iy;

    *dx = (cosine * ix + sine * forward) >> 12;
    *dz = (-sine * ix + cosine * forward) >> 12;
}

static void ow_update_camera(AldGame *game) {
    AldPlayer *player = &game->player;
    int32_t sine = isin(game->camera_yaw);
    int32_t cosine = icos(game->camera_yaw);
    int32_t limit = ALD_FX(ALD_OW_CAMERA_LIMIT);
    int32_t eye_x;
    int32_t eye_z;

    eye_x = player->position.x - sine * game->camera_distance;
    eye_z = player->position.z - cosine * game->camera_distance;
    game->camera_eye.x = ald_clamp(eye_x, -limit, limit);
    game->camera_eye.z = ald_clamp(eye_z, -limit, limit);
    game->camera_eye.y = player->position.y -
        ALD_FX(OW_CAMERA_HEIGHT + game->camera_pitch);
    game->camera_target.x = player->position.x;
    game->camera_target.z = player->position.z;
    game->camera_target.y = player->position.y - ALD_FX(OW_CAMERA_TARGET_HEIGHT);
}

void overworld_update(AldGame *game, const AldInput *input) {
    AldPlayer *player = &game->player;
    int32_t dx;
    int32_t dz;

    ++game->frame;
    if (game->status_time > 0) {
        --game->status_time;
    } else {
        game->status = ALD_STATUS_NONE;
    }

    /* START opens the map overlay; it also freezes the walker so the realm
     * cannot drift while the keeper reads it. */
    if (input->pressed & PAD_START) {
        game->map_open = !game->map_open;
    }

    /* Camera orbit: L1 + D-pad, and the analog right stick when present. */
    if (ald_abs(input->look_x) > 18) {
        game->camera_yaw = ald_angle_wrap(game->camera_yaw + (input->look_x >> 2));
    }
    if (ald_abs(input->look_y) > 18) {
        game->camera_pitch = ald_clamp(
            game->camera_pitch + (input->look_y >> 3),
            OW_PITCH_MIN, OW_PITCH_MAX);
    }
    if (input->held & PAD_L1) {
        if (input->held & PAD_LEFT) {
            game->camera_yaw = ald_angle_wrap(game->camera_yaw - 20);
        } else if (input->held & PAD_RIGHT) {
            game->camera_yaw = ald_angle_wrap(game->camera_yaw + 20);
        }
        if (input->held & PAD_UP) {
            game->camera_pitch = ald_clamp(
                game->camera_pitch + 6, OW_PITCH_MIN, OW_PITCH_MAX);
        } else if (input->held & PAD_DOWN) {
            game->camera_pitch = ald_clamp(
                game->camera_pitch - 6, OW_PITCH_MIN, OW_PITCH_MAX);
        }
    }

    game->player_moving = 0;

    if (!game->map_open) {
        ow_camera_movement(game, input, &dx, &dz);
        if (dx != 0 || dz != 0) {
            int32_t strength = ald_length_xz(dx, dz);
            int32_t speed;

            if (strength > 128) {
                strength = 128;
            }
            speed = (OW_PLAYER_SPEED * strength) >> 7;
            ald_normalize_xz(&dx, &dz, speed);
            if (dx != 0 || dz != 0) {
                player->position.x += dx;
                player->position.z += dz;
                player->walk_distance += ald_length_xz(dx, dz);
                game->player_moving = 1;

                {
                    int32_t desired = ald_atan2(dx, dz);
                    player->facing = ald_angle_approach(
                        player->facing, desired, OW_TURN_RATE);
                }

                {
                    int32_t limit = ALD_FX(ALD_OW_HALF - ALD_OW_MARGIN);
                    player->position.x = ald_clamp(
                        player->position.x, -limit, limit);
                    player->position.z = ald_clamp(
                        player->position.z, -limit, limit);
                }
            }
        } else {
            player->walk_distance = 0;
        }
    }

    player->position.y =
        ALD_FX(-overworld_height_at(player->position.x, player->position.z));

    ow_update_camera(game);
}
