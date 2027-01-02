#ifndef ALDERICH_OVERWORLD_H
#define ALDERICH_OVERWORLD_H

#include <stdint.h>
#include "ald_math.h"
#include "game.h"
#include "portals.h"

/* ---------------------------------------------------------------------------
 * The Alderich overworld: a streaming, chunked 3D heightmap of the canonical
 * realm, mapped from the upstream schematic atlas percentages (0..100) in
 * data/upstream/towns.json.
 *
 * Mapping (the upstream note calls the atlas "a keeper's diagram, not a
 * survey", so this is an authored projection, not real geography):
 *
 *     world_x = (atlas_x - 50) * 16      world_z = (atlas_y - 50) * 16
 *
 * with world -Y up and +Y... i.e. atlas y grows toward the south, matching
 * the camera (yaw 0 looks down +Z, "south" on the map).  One atlas point is
 * 16 world units; the realm is a 1600x1600 square centred on the origin.
 *
 * The terrain is a regular grid, 33x33 vertices (32x32 quads) spaced 50
 * world units apart, pre-baked once in overworld_bake().  Heights come from
 * integer value noise plus authored "anchor bumps" at canonical anchors
 * (Ashen Marches highlands in the north-east, the Mirrormere basin, the
 * Mournlands depression, the western sea).  Rendering projects the grid in
 * 4x4 chunks of 8x8 quads and skips chunks that fall behind the camera or
 * beyond the Grey Wind fog, mirroring the static courtyard chunk cull.
 *
 * Roads are baked into the per-tile terrain cell table at build time: any
 * tile whose centre lies within ROAD_HALF of a road segment connecting two
 * canonical settlements becomes a cobblestone quad.  Water, shore and
 * impassable rock are never painted as road; roads simply fade into the
 * shallows at the coast.
 *
 * Everything in here is integer 1.19.12 fixed point or plain integers: no
 * floating point, no heap.  Static tables only.
 * ------------------------------------------------------------------------- */

/* Grid geometry, in world units. */
#define ALD_OW_GRID_N 33                /* vertices per side */
#define ALD_OW_TILE_N 32                /* quads per side */
#define ALD_OW_SPACING 50
#define ALD_OW_EXTENT (ALD_OW_TILE_N * ALD_OW_SPACING)   /* 1600 */
#define ALD_OW_HALF (ALD_OW_EXTENT / 2)                  /* 800  */
#define ALD_OW_ATLAS_SCALE 16           /* world units per atlas point */
#define ALD_OW_MARGIN 24                /* player may not leave HALF-margin */

/* Terrain heights are whole world units, stored as int16. */
#define ALD_OW_HEIGHT_MAX 320
#define ALD_OW_WATER_LEVEL 0            /* sea/lake surface, world units */

/* Chunked streaming: 4x4 chunks of 8x8 quads. */
#define ALD_OW_CHUNK_TILES 8
#define ALD_OW_CHUNK_N (ALD_OW_TILE_N / ALD_OW_CHUNK_TILES)   /* 4 */

/* Road network: half-width of a cobblestone tile-paint in world units.  With
 * 50-unit tiles, a line crossing the grid can miss the nearest tile centre by
 * up to ~35 units (half a cell diagonal), so 40 keeps roads continuous
 * instead of breaking them into disconnected dots. */
#define ALD_OW_ROAD_HALF 40

/* How far the eye may travel before the camera boom is pulled in. */
#define ALD_OW_CAMERA_LIMIT (ALD_OW_HALF - 6)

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

/* Enters the overworld at Alderhelm's canonical coordinate, facing north;
 * zone set to ALD_ZONE_OVERWORLD; map closed. */
void overworld_enter(AldGame *game);

/* Enters the overworld at a specific 1.19.12 world position, used when a
 * local zone or road encounter returns the knight to the realm. */
void overworld_enter_at(AldGame *game, int32_t x_fixed, int32_t z_fixed);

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
 * nearest-grid lookup.  Used to seat billboards and the player. */
int32_t overworld_height_at(int32_t x_fixed, int32_t z_fixed);

/* Atlas percentage (0..100) of a world position -- the same schematic scale
 * as the upstream towns.json coordinates. */
void overworld_atlas_of(int32_t x_fixed, int32_t z_fixed,
                        int32_t *atlas_x, int32_t *atlas_y);

/* Region name of the nearest settlement to the given world position
 * (nearest by squared distance; ties broken by table order). */
const char *overworld_region_near(int32_t x_fixed, int32_t z_fixed);

#endif /* ALDERICH_OVERWORLD_H */
