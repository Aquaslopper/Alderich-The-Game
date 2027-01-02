#ifndef ALDERICH_OVERWORLD_H
#define ALDERICH_OVERWORLD_H

#include <stdint.h>
#include "ald_math.h"
#include "game.h"

/* ---------------------------------------------------------------------------
 * The Alderich overworld: faithful fixed-point conversion of the authored
 * Three.js benchmark in testbuild/src/game/buildOverworld.ts.
 *
 * The benchmark's world coordinates are `(atlas - 50) * 12` with a 160x160
 * quad grid of STEP=8 (10x10 chunks of 16x16 quads), and its height/biome/
 * road/prop rules are the source of truth.  Everything in that world is
 * uniformly scaled by ALD_TB_SCALE into the PS1 engine's world units:
 *
 *     c_world = tb_world * 15       (atlas point = 12 * 15 = 180 units)
 *
 * At that ratio the PS1 knight (87 units tall) and third-person camera
 * (360 units back) match the benchmark's 5.8-unit actor and 24-unit boom,
 * so terrain relief, roads, towns and props keep their authored proportions.
 *
 * height_at_world() below is a line-by-line integer translation of the
 * benchmark's overworldHeight(): the same valueNoise octaves, 9 anchors at
 * x0.42, Sea of Storms coast ramp, Mirrormere basin, and buildable town
 * plateaus.  Intermediate heights use 1/1024 of a benchmark unit so decimal
 * constants stay exact without floating point; the baked grid stores scaled
 * PS1 world units.
 *
 * Everything in here is integer 1.19.12 fixed point or plain integers: no
 * floating point, no heap.  Static tables only.
 * ------------------------------------------------------------------------- */

/* Uniform benchmark -> PS1 world-unit scale. */
#define ALD_TB_SCALE 15

/* Grid geometry in PS1 world units (benchmark STEP=8, N=160). */
#define ALD_OW_ATLAS_SCALE (12 * ALD_TB_SCALE)          /* 180 */
#define ALD_OW_SPACING (8 * ALD_TB_SCALE)               /* 120 */
#define ALD_OW_TILE_N 160
#define ALD_OW_GRID_N (ALD_OW_TILE_N + 1)               /* 161 */
#define ALD_OW_EXTENT (ALD_OW_TILE_N * ALD_OW_SPACING)  /* 19200 */
#define ALD_OW_HALF (ALD_OW_EXTENT / 2)                 /* 9600  */
#define ALD_OW_MARGIN (ALD_TB_SCALE * 20)               /* 300   */

/* Terrain heights are whole world units, stored as int16. */
#define ALD_OW_HEIGHT_MAX 600
#define ALD_OW_WATER_LEVEL 0            /* sea/lake surface, world units */

/* Chunked streaming: 10x10 chunks of 16x16 quads (17x17 shared verts). */
#define ALD_OW_CHUNK_TILES 16
#define ALD_OW_CHUNK_N (ALD_OW_TILE_N / ALD_OW_CHUNK_TILES)   /* 10 */

/* Benchmark ROAD_HALF = 5.2 world units, scaled to PS1 units. */
#define ALD_OW_ROAD_HALF 78

/* How far the eye may travel before the camera boom is pulled in. */
#define ALD_OW_CAMERA_LIMIT (ALD_OW_HALF - 6 * ALD_TB_SCALE)

/* Biome classes baked per tile (drives atlas cell + map-overlay colour). */
typedef enum {
    ALD_OW_BIOME_GRASS = 0,
    ALD_OW_BIOME_FOREST,
    ALD_OW_BIOME_WATER_DEEP,
    ALD_OW_BIOME_WATER_SHALLOW,
    ALD_OW_BIOME_WATER_FOAM,
    ALD_OW_BIOME_SHORE,
    ALD_OW_BIOME_ROAD,
    ALD_OW_BIOME_ROAD_WORN,
    ALD_OW_BIOME_ROAD_MOSS,
    ALD_OW_BIOME_ROAD_MOSS_WORN,
    ALD_OW_BIOME_ROCK,
    ALD_OW_BIOME_ROCK_SNOW,
    ALD_OW_BIOME_ASH,
    ALD_OW_BIOME_ASH_BONE
} AldOverworldBiome;

/* One drawable settlement/ruin marker on the overworld. */
typedef struct {
    int32_t atlas_x;
    int32_t atlas_y;
    int32_t world_x;                  /* world units, 1.19.12 not applied */
    int32_t world_z;
    int32_t icon;                     /* ALD_OW_ICON_* */
    const char *name;                 /* points into world_atlas_data.h */
    const char *region;
} AldOverworldMarker;

#define ALD_OW_ICON_TOWER 0
#define ALD_OW_ICON_VILLAGE 1
#define ALD_OW_ICON_RUIN 2
#define ALD_OW_ICON_PLAYER 3

/* Order of the markers table: settlements first, then ruins. */
#define ALD_OW_SETTLEMENT_COUNT 16
#define ALD_OW_RUIN_COUNT 7
#define ALD_OW_MARKER_COUNT (ALD_OW_SETTLEMENT_COUNT + ALD_OW_RUIN_COUNT)

/* Builds the heightmap, per-tile biome/cell table and road network.  Called
 * once from render_init(); safe to call again to rebuild (idempotent). */
void overworld_bake(void);

/* Enters the overworld: player stands at the alderhelm canonical coordinate,
 * facing north; zone set to ALD_ZONE_OVERWORLD; map closed. */
void overworld_enter(AldGame *game);

/* Per-frame overworld simulation (movement, camera, map toggle, marker
 * walking bounds).  Replaces the arena update entirely while in the zone. */
void overworld_update(AldGame *game, const AldInput *input);

/* Read-only accessors for the renderer.  All pointers stay valid for the
 * lifetime of the process (static storage). */
const int16_t *overworld_heights(void);      /* GRID_N*GRID_N, world units */
const uint8_t *overworld_tile_biome(void);   /* TILE_N*TILE_N, AldOverworldBiome */
const uint8_t *overworld_tile_cell_col(void);/* TILE_N*TILE_N, atlas cell col */
const uint8_t *overworld_tile_cell_row(void);/* TILE_N*TILE_N, atlas cell row */
const uint8_t *overworld_tile_shade(void);   /* TILE_N*TILE_N, 0..255 */

/* Marker table (settlements then ruins, canonical order).  Valid after
 * overworld_bake(). */
const AldOverworldMarker *overworld_markers(void);

/* Height (world units) of the terrain surface at a 1.19.12 world position,
 * bilinear across the shared vertex grid.  Used to seat billboards/player. */
int32_t overworld_height_at(int32_t x_fixed, int32_t z_fixed);

/* Benchmark overworldHeight() converted to C: returns 1/1024 of a benchmark
 * world unit at a PS1 world position (1.19.12), or at a benchmark position
 * when called through overworld_tb_height(). */
int32_t overworld_tb_height_at(int32_t x_fixed, int32_t z_fixed);
int32_t overworld_tb_height(int32_t tb_x_fp, int32_t tb_z_fp);

/* Distance from a PS1 world position to the nearest road, in 1/1024 of a
 * benchmark world unit (99999*1024 if far from every road). */
int32_t overworld_tb_road_distance(int32_t x_fixed, int32_t z_fixed);

/* Atlas percentage (0..100) of a world position -- the same schematic scale
 * as the upstream towns.json coordinates. */
void overworld_atlas_of(int32_t x_fixed, int32_t z_fixed,
                        int32_t *atlas_x, int32_t *atlas_y);

/* Region name of the nearest settlement to the given world position
 * (nearest by squared distance; ties broken by table order). */
const char *overworld_region_near(int32_t x_fixed, int32_t z_fixed);

/* The zone identifiers stored in AldGame.zone. */
enum {
    ALD_ZONE_OUTER_GATE = 0,
    ALD_ZONE_OVERWORLD = 1
};

#endif /* ALDERICH_OVERWORLD_H */
