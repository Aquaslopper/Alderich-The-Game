/* The Alderich overworld: heightmap bake, canonical marker placement, road
 * network and the per-frame overworld simulation.  See overworld.h for the
 * coordinate mapping and the streaming/chunking contract.
 *
 * Nothing in this file touches the GPU; render.c owns all drawing.  Every
 * table is static storage and every computation is integer. */

#include <string.h>
#include <psxpad.h>
#include "overworld.h"
#include "portals.h"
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

/* The western sea claims every tile whose height falls to the water line. */
#define OW_SEA_START (-450)             /* world units; ramp descends westward */

/* ------------------------------------------------------------------------ */
/* Integer value noise (deterministic)                                      */
/* ------------------------------------------------------------------------ */

static uint32_t noise_hash(int32_t x, int32_t y, int32_t seed) {
    uint32_t h = (uint32_t)x * 374761393u +
                 (uint32_t)y * 668265263u +
                 (uint32_t)seed * 2246822519u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h ^= h >> 16;
    return h & 1023u;                   /* 0..1023 */
}

static int32_t smooth_step(int32_t t) { /* t in 0..1024 -> 0..1024 */
    return (int32_t)((((int64_t)t * t) * (3072 - 2 * t)) >> 20);
}

/* Bilinear value noise in 0..1023.  x, z must be non-negative: the caller
 * offsets world coordinates by +ALD_OW_HALF first. */
static int32_t value_noise(int32_t x, int32_t z, int32_t cell, int32_t seed) {
    int32_t fx = x / cell;
    int32_t fz = z / cell;
    int32_t tx = ((x - fx * cell) * 1024) / cell;
    int32_t tz = ((z - fz * cell) * 1024) / cell;
    int32_t sx = smooth_step(tx);
    int32_t sz = smooth_step(tz);
    int32_t a = (int32_t)noise_hash(fx, fz, seed);
    int32_t b = (int32_t)noise_hash(fx + 1, fz, seed);
    int32_t c = (int32_t)noise_hash(fx, fz + 1, seed);
    int32_t d = (int32_t)noise_hash(fx + 1, fz + 1, seed);
    int32_t top = a + (((b - a) * sx) >> 10);
    int32_t bot = c + (((d - c) * sx) >> 10);
    return top + (((bot - top) * sz) >> 10);
}

/* ------------------------------------------------------------------------ */
/* Terrain height                                                           */
/* ------------------------------------------------------------------------ */

static int32_t lift_town(int32_t x, int32_t z, int32_t h);

/* Authored "anchor bumps" at canonical anchors.  dx/dz are in atlas points
 * (0..100), heights in world units.  Negative anchors dig basins (the
 * Mirrormere lake, the Mournlands depression). */
typedef struct {
    int32_t ax;
    int32_t az;
    int32_t height;
    int32_t radius;                     /* atlas points */
} OwAnchor;

static const OwAnchor OW_ANCHORS[] = {
    { 71, 24, 168, 10 },   /* Ironhold, Ashen Marches */
    { 65, 18, 118, 9 },    /* Highcrag, the Dwarf Gate */
    { 80, 44, 38, 9 },     /* Thornwatch, Thornwood */
    { 84, 54, 30, 7 },     /* Eastern Ford */
    { 47, 46, 26, 9 },     /* Alderhelm, Hill of Crowns */
    { 61, 40, -64, 8 },    /* Lake Mirrormere basin */
    { 60, 35, -30, 5 },    /* The Lamp Shore */
    { 46, 83, -16, 12 },   /* Mournlands depression (Velmora) */
    { 50, 79, -12, 8 },    /* Barrowgate, the Last Gate */
};
#define OW_ANCHOR_COUNT (int32_t)(sizeof(OW_ANCHORS) / sizeof(OW_ANCHORS[0]))

/* World units -> schematic atlas percentage (0..100), truncated toward
 * negative infinity for negative inputs. */
static int32_t world_to_atlas(int32_t world) {
    int32_t scaled = world + ALD_OW_HALF;      /* 0..1600 for in-map points */
    int32_t atlas = scaled / ALD_OW_ATLAS_SCALE;
    if (world < -ALD_OW_HALF) {
        atlas = 0;
    } else if (atlas > 100) {
        atlas = 100;
    }
    return atlas;
}

static int32_t height_at_world(int32_t x, int32_t z) {
    int32_t xn = x + ALD_OW_HALF;              /* 0..1600 */
    int32_t zn = z + ALD_OW_HALF;
    int32_t h;
    int32_t ax;
    int32_t az;
    int32_t i;

    /* Rolling base hills plus a finer octave for up-close detail. */
    h = (value_noise(xn, zn, 150, 17) * 46) >> 10;   /* 0..46 */
    h += (value_noise(xn, zn, 62, 41) * 16) >> 10;   /* 0..16 */

    ax = world_to_atlas(x);
    az = world_to_atlas(z);

    for (i = 0; i < OW_ANCHOR_COUNT; ++i) {
        int32_t dx = ax - OW_ANCHORS[i].ax;
        int32_t dz = az - OW_ANCHORS[i].az;
        int32_t d2 = dx * dx + dz * dz;
        int32_t r = OW_ANCHORS[i].radius;
        int32_t r2 = r * r;
        if (d2 < r2) {
            h += (OW_ANCHORS[i].height * (r2 - d2)) / r2;
        }
    }

    /* The Sea of Storms (Stormreach coast): a westward ramp into the sea,
     * its headland line wobbled by smooth noise so the coast is no ruler
     * line. */
    {
        int32_t coast = OW_SEA_START +
            ((value_noise(xn, zn, 80, 77) - 512) >> 3);
        if (x < coast) {
            h -= ((coast - x) * 12) >> 4;
        }
        /* Keep dry land above the water line.  Lake Mirrormere and the
         * Lamp Shore are the spots the water legitimately claims; the
         * Mournlands sag but stay dry. */
        {
            int32_t ldx = ax - 61;
            int32_t ldz = az - 40;
            int32_t in_lake = (ldx * ldx + ldz * ldz) < 100;
            if (!in_lake && x >= coast && h < 3) {
                h = 3;
            }
        }
    }

    /* Town sites are raised above the water line. */
    h = lift_town(x, z, h);
    return h;
}

/* ------------------------------------------------------------------------ */
/* Road network                                                             */
/* ------------------------------------------------------------------------ */

typedef struct {
    const char *from_id;
    const char *to_id;
} OwRoad;

/* The kingdom's roads, joining canonical settlements: the King's Road runs
 * north-south through Alderhelm and the Silverflow Ford, the Coast road
 * binds the Stormreach ports, the Barrow Road runs to Velmora, and the east
 * road crosses the Thornwood. */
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
    { "highcrag", "ironhold" },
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
    int32_t x;                          /* 1.19.12 world units */
    int32_t z;
} OwPoint;

static OwPoint road_points[(OW_ROAD_COUNT + OW_TRAIL_COUNT) * 2];
static int32_t road_count;

/* Settlement world positions, whole world units.  Filled by
 * resolve_settlements() before the heightmap is baked: town sites are
 * lifted above the water line (see below). */
static int32_t town_wx[ALD_OW_SETTLEMENT_COUNT];
static int32_t town_wz[ALD_OW_SETTLEMENT_COUNT];
static int32_t town_count;

static void resolve_settlements(void) {
    int32_t i;

    town_count = 0;
    for (i = 0; i < alderich_world_settlement_count() &&
         i < ALD_OW_SETTLEMENT_COUNT; ++i) {
        const AlderichWorldSettlement *s =
            alderich_world_settlement_at_index(i);
        town_wx[town_count] = (s->atlas_x - 50) * ALD_OW_ATLAS_SCALE;
        town_wz[town_count] = (s->atlas_y - 50) * ALD_OW_ATLAS_SCALE;
        ++town_count;
    }
}

/* Towns are founded on dry, buildable ground: a flat plateau of
 * TOWN_LIFT_HEIGHT within TOWN_LIFT_PLATEAU of each settlement, eased back
 * into the surrounding terrain out to TOWN_LIFT_RADIUS (only upward, never
 * downward).  Without the plateau, deep basins such as Lake Mirrormere would
 * still drown the villages the keeper drew at their centres. */
#define TOWN_LIFT_RADIUS 60
#define TOWN_LIFT_PLATEAU 32
#define TOWN_LIFT_HEIGHT 10
static int32_t lift_town(int32_t x, int32_t z, int32_t h) {
    int32_t i;

    for (i = 0; i < town_count; ++i) {
        int32_t dx = x - town_wx[i];
        int32_t dz = z - town_wz[i];
        uint32_t d2 = (uint32_t)(dx * dx + dz * dz);
        if (d2 < TOWN_LIFT_RADIUS * TOWN_LIFT_RADIUS) {
            uint32_t dist = ald_isqrt(d2);
            int32_t factor;
            if (h >= TOWN_LIFT_HEIGHT) {
                continue;
            }
            if (dist <= TOWN_LIFT_PLATEAU) {
                factor = 100;
            } else {
                factor = 100 * (int32_t)(TOWN_LIFT_RADIUS - dist) /
                    (TOWN_LIFT_RADIUS - TOWN_LIFT_PLATEAU);
            }
            h += ((TOWN_LIFT_HEIGHT - h) * factor + 50) / 100;
            if (dist <= TOWN_LIFT_PLATEAU && h < TOWN_LIFT_HEIGHT) {
                h = TOWN_LIFT_HEIGHT;
            }
        }
    }
    return h;
}

/* Squared distance from point P to segment AB, in the caller's fixed-point
 * scale squared.  int64 intermediates keep every road segment exact. */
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
            ALD_FX((a->atlas_x - 50) * ALD_OW_ATLAS_SCALE);
        road_points[road_count * 2].z =
            ALD_FX((a->atlas_y - 50) * ALD_OW_ATLAS_SCALE);
        road_points[road_count * 2 + 1].x =
            ALD_FX((b->atlas_x - 50) * ALD_OW_ATLAS_SCALE);
        road_points[road_count * 2 + 1].z =
            ALD_FX((b->atlas_y - 50) * ALD_OW_ATLAS_SCALE);
        ++road_count;
    }
    for (i = 0; i < OW_TRAIL_COUNT; ++i) {
        road_points[road_count * 2].x =
            ALD_FX((OW_TRAILS[i].ax - 50) * ALD_OW_ATLAS_SCALE);
        road_points[road_count * 2].z =
            ALD_FX((OW_TRAILS[i].az - 50) * ALD_OW_ATLAS_SCALE);
        road_points[road_count * 2 + 1].x =
            ALD_FX((OW_TRAILS[i].bx - 50) * ALD_OW_ATLAS_SCALE);
        road_points[road_count * 2 + 1].z =
            ALD_FX((OW_TRAILS[i].bz - 50) * ALD_OW_ATLAS_SCALE);
        ++road_count;
    }
}

/* Squared distance from a whole-unit world position to the nearest road
 * segment, in the scaled fixed-point space of dist_sq_to_segment(). */
static int64_t road_distance_sq(int32_t wx, int32_t wz) {
    int64_t px = ALD_FX(wx) >> 4;
    int64_t pz = ALD_FX(wz) >> 4;
    int64_t best = 0x7FFFFFFFFFFFFFLL;
    int32_t i;

    for (i = 0; i < road_count; ++i) {
        const OwPoint *a = &road_points[i * 2];
        const OwPoint *b = &road_points[i * 2 + 1];
        int64_t d2 = dist_sq_to_segment(
            px, pz, (int64_t)a->x >> 4, (int64_t)a->z >> 4,
            (int64_t)b->x >> 4, (int64_t)b->z >> 4);
        if (d2 < best) {
            best = d2;
        }
    }
    return best;
}

static int32_t tile_has_road(int32_t cx, int32_t cz) {
    int32_t half = ALD_OW_ROAD_HALF;
    /* All road endpoints are 1.19.12 (4096/unit).  Dividing every coordinate
     * by 16 scales the whole problem by 256: squared intermediates stay far
     * below the int64 ceiling even for the longest 1600-unit road segment,
     * and the squared half-width limit scales by the same 256^2. */
    int64_t limit = ((int64_t)half * half * ALD_ONE * ALD_ONE) >> 8;
    return road_distance_sq(cx, cz) < limit;
}

int32_t overworld_road_near(int32_t world_x, int32_t world_z, int32_t margin) {
    int64_t limit = ((int64_t)margin * margin * ALD_ONE * ALD_ONE) >> 8;
    return road_distance_sq(world_x, world_z) < limit;
}

/* ------------------------------------------------------------------------ */
/* Static baked tables                                                      */
/* ------------------------------------------------------------------------ */

static int16_t ow_heights[ALD_OW_GRID_N * ALD_OW_GRID_N];
static uint8_t ow_tile_biome[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_tile_col[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_tile_row[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_tile_shade[ALD_OW_TILE_N * ALD_OW_TILE_N];
static uint8_t ow_chunk_water[ALD_OW_CHUNK_N * ALD_OW_CHUNK_N];
static AldOverworldMarker ow_markers[ALD_OW_MARKER_COUNT];
static int32_t ow_baked;

static int32_t grid_index(int32_t i, int32_t j) {
    return j * ALD_OW_GRID_N + i;
}

static int32_t tile_index(int32_t i, int32_t j) {
    return j * ALD_OW_TILE_N + i;
}

/* Biome test helpers, in world units.  Region borders follow the schematic
 * atlas bands with a coherent noise wobble so they do not look like boxes. */
static int32_t in_mournlands(int32_t cz, int32_t edge) {
    return cz > (74 - 50) * ALD_OW_ATLAS_SCALE + edge;   /* atlas y > 74 */
}

static int32_t in_ashen_marches(int32_t cx, int32_t cz, int32_t edge) {
    return cx > (58 - 50) * ALD_OW_ATLAS_SCALE + edge &&
           cz < (30 - 50) * ALD_OW_ATLAS_SCALE - edge;   /* atlas x > 58, y < 30 */
}

static int32_t in_thornwood(int32_t cx, int32_t cz, int32_t edge) {
    return cx > (68 - 50) * ALD_OW_ATLAS_SCALE + edge &&
           cz > (36 - 50) * ALD_OW_ATLAS_SCALE + edge &&
           cz < (66 - 50) * ALD_OW_ATLAS_SCALE - edge;
}

static void classify_tile(int32_t i, int32_t j, int32_t cx, int32_t cz,
                          int32_t height) {
    int32_t index = tile_index(i, j);
    int32_t biome;
    int32_t edge;
    uint32_t variant = noise_hash(i * 2 + 1, j * 2 + 1, 91);

    /* +/-60 world units (a little over one tile) of smooth boundary wobble. */
    edge = ((value_noise(cx + ALD_OW_HALF, cz + ALD_OW_HALF, 110, 137) - 512) *
            120) >> 10;

    if (height <= ALD_OW_WATER_LEVEL) {
        biome = height < -10 ? ALD_OW_BIOME_WATER_DEEP :
                               ALD_OW_BIOME_WATER_SHALLOW;
    } else if (height <= 3) {
        biome = ALD_OW_BIOME_SHORE;
    } else if (in_mournlands(cz, edge)) {
        biome = (variant & 3) == 0 ? ALD_OW_BIOME_ASH_BONE : ALD_OW_BIOME_ASH;
    } else if (in_ashen_marches(cx, cz, edge)) {
        biome = (cz < -430 + edge && (variant & 1)) ?
            ALD_OW_BIOME_ROCK_SNOW : ALD_OW_BIOME_ROCK;
    } else if (in_thornwood(cx, cz, edge)) {
        biome = ALD_OW_BIOME_FOREST;
    } else {
        biome = ALD_OW_BIOME_GRASS;
    }

    /* Roads cross all biomes except open water and surf. */
    if (biome == ALD_OW_BIOME_GRASS || biome == ALD_OW_BIOME_FOREST ||
        biome == ALD_OW_BIOME_ASH || biome == ALD_OW_BIOME_ASH_BONE ||
        biome == ALD_OW_BIOME_ROCK || biome == ALD_OW_BIOME_ROCK_SNOW) {
        if (tile_has_road(cx, cz)) {
            switch (variant & 3) {
                case 0: biome = ALD_OW_BIOME_ROAD; break;
                case 1: biome = ALD_OW_BIOME_ROAD_WORN; break;
                case 2: biome = ALD_OW_BIOME_ROAD_MOSS; break;
                default: biome = ALD_OW_BIOME_ROAD_MOSS_WORN; break;
            }
        }
    }
    ow_tile_biome[index] = (uint8_t)biome;
}

/* Maps a biome to its cell inside the overworld terrain atlas
 * (src/generated/overworld_atlas.h).  The two grass, forest and road
 * variants are chosen from a stable per-tile variant hash so large regions
 * do not read as one flat fill. */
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
        case ALD_OW_BIOME_ROCK:           *col = 0; *row = 3; break;
        case ALD_OW_BIOME_ROCK_SNOW:      *col = 1; *row = 3; break;
        case ALD_OW_BIOME_ASH:            *col = 2; *row = 3; break;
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

/* Ruins carry no upstream coordinates; anchor each to the settlement the
 * chronicle ties it to (schematic, like everything else on the keeper's
 * diagram), nudged off the settlement's own icon. */
static const struct {
    const char *ruin_id;
    const char *anchor_id;
    int32_t offset_x;
    int32_t offset_z;
} OW_RUIN_ANCHORS[ALD_OW_RUIN_COUNT] = {
    { "velmora-mournstone-vault", "velmora-ruin",  26, 18 },
    { "embervein-deep-seal",      "highcrag",     -44, -34 },
    { "eastern-ford",             "eastern-ford",  30, 24 },
    { "sunken-bell-depths",       "ravensbridge",  38, 26 },
    { "barrowgate-last-gate",     "barrowgate",    32, -22 },
    { "spire-third-drawer",       "alderhelm",     32, -26 },
    { "hollow-quay-berth",        "hollow-quay",   32, -18 },
};

static void bake_markers(void) {
    int32_t i;
    int32_t count = alderich_world_settlement_count();

    memset(ow_markers, 0, sizeof(ow_markers));

    for (i = 0; i < count && i < ALD_OW_SETTLEMENT_COUNT; ++i) {
        const AlderichWorldSettlement *s =
            alderich_world_settlement_at_index(i);
        AldOverworldMarker *m = &ow_markers[i];
        m->atlas_x = s->atlas_x;
        m->atlas_y = s->atlas_y;
        m->world_x = (s->atlas_x - 50) * ALD_OW_ATLAS_SCALE;
        m->world_z = (s->atlas_y - 50) * ALD_OW_ATLAS_SCALE;
        m->icon = strcmp(s->kind, "ruin") == 0 ? ALD_OW_ICON_RUIN :
            (kind_is_tower(s->kind) ? ALD_OW_ICON_TOWER : ALD_OW_ICON_VILLAGE);
        m->name = s->name;
        m->region = s->region;
    }

    for (i = 0; i < ALD_OW_RUIN_COUNT; ++i) {
        const AlderichWorldRuin *ruin = alderich_world_ruin_at_index(i);
        const AlderichWorldSettlement *anchor;
        AldOverworldMarker *m = &ow_markers[ALD_OW_SETTLEMENT_COUNT + i];

        if (ruin == NULL) {
            continue;
        }
        anchor = alderich_world_settlement_by_id(OW_RUIN_ANCHORS[i].anchor_id);
        if (anchor == NULL) {
            continue;
        }
        m->atlas_x = anchor->atlas_x;
        m->atlas_y = anchor->atlas_y;
        m->world_x = (anchor->atlas_x - 50) * ALD_OW_ATLAS_SCALE +
                     OW_RUIN_ANCHORS[i].offset_x;
        m->world_z = (anchor->atlas_y - 50) * ALD_OW_ATLAS_SCALE +
                     OW_RUIN_ANCHORS[i].offset_z;
        m->icon = ALD_OW_ICON_RUIN;
        m->name = ruin->name;
        m->region = ruin->region;
    }
}

static void bake_tile_shades(void) {
    int32_t i;
    int32_t j;

    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            const int32_t h00 = ow_heights[grid_index(i, j)];
            const int32_t h10 = ow_heights[grid_index(i + 1, j)];
            const int32_t h01 = ow_heights[grid_index(i, j + 1)];
            const int32_t h11 = ow_heights[grid_index(i + 1, j + 1)];
            const int32_t h_west = h00 + h01;
            const int32_t h_east = h10 + h11;
            const int32_t h_south = h01 + h11;
            const int32_t h_north = h00 + h10;
            int32_t shade;
            int32_t index = tile_index(i, j);

            /* Sun low in the west (the Grey Wind): west-facing slopes catch
             * it.  Neighbouring rows pick up a weaker north-light term.  A
             * small hash jitter keeps big faces from banding.  With 20-unit
             * spacing the local gradient is half the old 50-unit one, so the
             * directional terms are doubled to keep the same relief. */
            shade = 214 + ((h_west - h_east) << 1) + (h_south - h_north);
            shade += (int32_t)(noise_hash(i, j, 91) & 15u) - 8;
            if (ow_tile_biome[index] == ALD_OW_BIOME_WATER_DEEP ||
                ow_tile_biome[index] == ALD_OW_BIOME_WATER_SHALLOW ||
                ow_tile_biome[index] == ALD_OW_BIOME_WATER_FOAM) {
                shade = 224 + (int32_t)(noise_hash(i, j, 57) & 15u);
            }
            if (shade < 160) {
                shade = 160;
            } else if (shade > 246) {
                shade = 246;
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

    /* Settlement positions come first: height_at_world() lifts town sites
     * above the water line. */
    resolve_settlements();

    /* Vertex heights on the 33x33 grid. */
    for (j = 0; j < ALD_OW_GRID_N; ++j) {
        for (i = 0; i < ALD_OW_GRID_N; ++i) {
            int32_t x = -ALD_OW_HALF + i * ALD_OW_SPACING;
            int32_t z = -ALD_OW_HALF + j * ALD_OW_SPACING;
            int32_t h = height_at_world(x, z);
            if (h > ALD_OW_HEIGHT_MAX) {
                h = ALD_OW_HEIGHT_MAX;
            } else if (h < -ALD_OW_HEIGHT_MAX) {
                h = -ALD_OW_HEIGHT_MAX;
            }
            ow_heights[grid_index(i, j)] = (int16_t)h;
        }
    }

    /* Roads need the canonical coordinates; resolve them once. */
    resolve_roads();

    /* Per-tile biome, atlas cell and shade. */
    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            int32_t cx = -ALD_OW_HALF + i * ALD_OW_SPACING + ALD_OW_SPACING / 2;
            int32_t cz = -ALD_OW_HALF + j * ALD_OW_SPACING + ALD_OW_SPACING / 2;
            int32_t h = (ow_heights[grid_index(i, j)] +
                         ow_heights[grid_index(i + 1, j)] +
                         ow_heights[grid_index(i, j + 1)] +
                         ow_heights[grid_index(i + 1, j + 1)]) >> 2;
            classify_tile(i, j, cx, cz, h);
        }
    }
    bake_tile_shades();

    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            int32_t index = tile_index(i, j);
            uint32_t variant = noise_hash(i * 2 + 1, j * 2 + 1, 91);
            biome_to_cell(ow_tile_biome[index], variant,
                          &ow_tile_col[index], &ow_tile_row[index]);
        }
    }

    /* Shore surf: any shallow water tile touching dry land foams.  Baked as
     * its own biome so the renderer can animate it. */
    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            int32_t index = tile_index(i, j);
            int32_t touches_land = 0;
            int32_t di;
            int32_t dj;
            if (ow_tile_biome[index] != ALD_OW_BIOME_WATER_SHALLOW) {
                continue;
            }
            for (dj = -1; dj <= 1; ++dj) {
                for (di = -1; di <= 1; ++di) {
                    int32_t ni = i + di;
                    int32_t nj = j + dj;
                    if (ni < 0 || nj < 0 || ni >= ALD_OW_TILE_N ||
                        nj >= ALD_OW_TILE_N) {
                        continue;
                    }
                    if (ow_tile_biome[tile_index(ni, nj)] !=
                        ALD_OW_BIOME_WATER_DEEP &&
                        ow_tile_biome[tile_index(ni, nj)] !=
                        ALD_OW_BIOME_WATER_SHALLOW) {
                        touches_land = 1;
                    }
                }
            }
            if (touches_land) {
                ow_tile_biome[index] = ALD_OW_BIOME_WATER_FOAM;
                ow_tile_col[index] = 2;
                ow_tile_row[index] = 1;
            }
        }
    }

    /* Mark chunks that contain any water tile so the renderer only projects
     * the flat y=0 water plane for those chunks. */
    memset(ow_chunk_water, 0, sizeof(ow_chunk_water));
    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            int32_t b = ow_tile_biome[tile_index(i, j)];
            if (b == ALD_OW_BIOME_WATER_DEEP ||
                b == ALD_OW_BIOME_WATER_SHALLOW ||
                b == ALD_OW_BIOME_WATER_FOAM) {
                ow_chunk_water[(j / ALD_OW_CHUNK_TILES) * ALD_OW_CHUNK_N +
                               (i / ALD_OW_CHUNK_TILES)] = 1;
            }
        }
    }

    bake_markers();
    ow_baked = 1;
}

const uint8_t *overworld_chunk_water(void) {
    return ow_chunk_water;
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
    int32_t xn = ALD_TO_UNITS(x_fixed) + ALD_OW_HALF;
    int32_t zn = ALD_TO_UNITS(z_fixed) + ALD_OW_HALF;
    int32_t i = xn / ALD_OW_SPACING;
    int32_t j = zn / ALD_OW_SPACING;
    int32_t tx;
    int32_t tz;
    int32_t h00;
    int32_t h10;
    int32_t h01;
    int32_t h11;
    int32_t top;
    int32_t bot;

    if (i < 0) {
        i = 0;
    } else if (i >= ALD_OW_GRID_N - 1) {
        i = ALD_OW_GRID_N - 2;
    }
    if (j < 0) {
        j = 0;
    } else if (j >= ALD_OW_GRID_N - 1) {
        j = ALD_OW_GRID_N - 2;
    }
    /* 1 / 20 in 1.12 = 204.8 -> 205; division-free bilinear weights. */
    tx = ((xn - i * ALD_OW_SPACING) * 205) >> 12;
    tz = ((zn - j * ALD_OW_SPACING) * 205) >> 12;
    if (tx > ALD_ONE) {
        tx = ALD_ONE;
    }
    if (tz > ALD_ONE) {
        tz = ALD_ONE;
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

    overworld_enter_at(game,
        ALD_FX((ax - 50) * ALD_OW_ATLAS_SCALE),
        ALD_FX(((az + 3) - 50) * ALD_OW_ATLAS_SCALE));
}

void overworld_enter_at(AldGame *game, int32_t x_fixed, int32_t z_fixed) {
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
    game->local_zone = -1;
    game->origin_portal = -1;
    game->encounter_index = -1;
    game->portal_index = -1;
    game->exit_prompt = 0;
    game->transition = 0;
    game->transition_time = 0;
    game->transition_target = ALD_ZONE_OVERWORLD;
    game->transition_portal = -1;
    game->transition_encounter = -1;

    memset(&game->player, 0, sizeof(game->player));
    game->player.position.x = x_fixed;
    game->player.position.z = z_fixed;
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
        /* sine/cosine are 1.12 and the distance is whole units, so the
         * products are already 1.19.12 world units. */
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

    /* Camera forward is +Z at yaw zero; right is +X at yaw zero.  The result
     * is in stick units (about -128..128), same convention as game.c. */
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

                /* The realm is bounded by the map's edge. */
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

    /* Stand on the terrain surface. */
    player->position.y =
        ALD_FX(-overworld_height_at(player->position.x, player->position.z));

    /* Step 2.3: interactive gate prompt and roaming road encounters.  A gate
     * always wins over a road wraith so the player can enter a town in peace. */
    encounter_tick();
    game->portal_index = portal_nearest(
        player->position.x, player->position.z, ALD_PORTAL_PROMPT_RADIUS);
    if (!game->map_open && game->portal_index >= 0 &&
        (input->pressed & PAD_CROSS)) {
        game_begin_transition(game, ALD_ZONE_LOCAL, game->portal_index, -1);
        ow_update_camera(game);
        return;
    }
    if (!game->map_open && game->portal_index < 0) {
        int32_t hitch = encounter_nearest(
            player->position.x, player->position.z,
            ALD_ENCOUNTER_TRIGGER_RADIUS, game->frame);
        if (hitch >= 0) {
            game_begin_transition(game, ALD_ZONE_LOCAL, -1, hitch);
            ow_update_camera(game);
            return;
        }
    }

    ow_update_camera(game);
}
