#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <psxapi.h>
#include <psxgpu.h>
#include <psxgte.h>
#include <psxpad.h>
#include <inline_c.h>
#include "render.h"
#include "lore.h"
#include "world.h"
#include "generated/hero_atlas.h"
#include "generated/enemy_atlas.h"
#include "generated/environment_atlas.h"
#include "generated/fx_atlas.h"
#include "generated/ui_atlas.h"
#include "generated/overworld_atlas.h"
#include "generated/overworld_icons_atlas.h"
#include "overworld.h"
#include "portals.h"

#define OT_LENGTH 2048
#define PACKET_WORDS 49152
#define PACKET_BYTES (PACKET_WORDS * 4)
#define NEAR_CLIP 40
#define PROJECTION_DISTANCE 240                  /* GTE focal length (H) */
#define MAX_VERTS 16
#define MAX_CLIP 8

/* Grey Wind mist.  The fog colour IS the framebuffer clear colour, so distant
 * stonework dissolves into the background instead of stopping at an edge. */
#define MIST_R 24
#define MIST_G 27
#define MIST_B 35
#define FOG_FAR 2600
#define FOG_SHIFT 3                              /* ramp spans 256 << 3 units */
#define FOG_NEAR (FOG_FAR - (256 << FOG_SHIFT))
#define FOG_MAX 220

/* Mesh-level culling margins, in view-space units. */
#define CULL_BEHIND 150
#define CULL_SIDE 250

/* Depth biases (in GTE depth units).  Larger values are drawn earlier, so a
 * positive bias puts a primitive underneath the things that share its depth. */
#define BIAS_NONE 0
#define BIAS_SHADOW 16
#define BIAS_FLOOR 160
#define BIAS_EFFECT (-60)

#define TEX_SIZE 64
#define TEX_VRAM_Y 256
#define TILE_COUNT 10
#define TILE_SIZE 108
#define TILE_HALF 54
#define ARENA_EDGE ALD_ARENA_EDGE

/* Profiler: an NTSC frame is 262 scanlines (240 visible + blanking).  Root
 * Counter 1 counts HBlank periods, so GetRCnt(RCntCNT1) reset at the top of
 * the frame reads directly in scanlines spent on game_update()+render_draw()
 * before VSync(0).  Anything over 262 misses the next VBlank and drops the
 * game to 30 FPS; the budget for a locked 60 FPS is well under 220. */
#define PROFILER_FRAME_SCANLINES 262

/* Shared courtyard floor grid: 11x11 shared vertices, 100 textured quads,
 * instead of 100 draw_mesh calls (400 vertex transforms + 200 triangles). */
#define FLOOR_GRID_N 11
#define FLOOR_VERT_COUNT (FLOOR_GRID_N * FLOOR_GRID_N)
#define FLOOR_TILE_COUNT (TILE_COUNT * TILE_COUNT)

/* Pre-baked static courtyard geometry (walls, merlons, pillars, arch). */
#define STATIC_MAX_VERTS 1280
#define STATIC_MAX_FACES 1024
#define STATIC_MAX_CHUNKS 64
#define STATIC_MAX_STYLES 8

#define BANNER_SOLID_FRAMES 120
#define BANNER_FADE_END 180
#define VANQUISHED_FRAMES 150

/* HUD layers: text draws last (slot 0), a bar's fill sits over its dark
 * backing (slot 1 over slot 2).  3D geometry never reaches slot 3 or below. */
#define HUD_TEXT_SLOT 0
#define HUD_FILL_SLOT 1
#define HUD_BACK_SLOT 2

/* Sword swing (phase = frames since the attack began). */
#define SWING_WINDUP_END 6
#define SWING_STRIKE_END 12
#define SWING_YAW_START 910
#define SWING_YAW_END (-680)
#define SWING_ARC_FADE_END 15

/* Materials.  MAT_NONE draws flat-shaded polygons with absolute RGB; every
 * other material draws POLY_FT3-style textured polygons where the RGB values
 * are modulation tints (128 = unchanged texel). */
enum {
    MAT_NONE = -1,
    MAT_COBBLE = 0,
    MAT_ASHLAR,
    MAT_IRON,
    MAT_CLOTH,
    MAT_ENV_STONE,      /* environment page: ashlar cell */
    MAT_ENV_ARCH,       /* environment page: arch trim cell */
    MAT_OW_FOREST,      /* overworld page: forest foliage cell */
    MAT_OW_ROCK         /* overworld page: rock/scree cell */
};

typedef struct {
    DISPENV disp;
    DRAWENV draw;
    uint32_t ot[OT_LENGTH];
    uint32_t packets[PACKET_WORDS];
} RenderBuffer;

typedef struct {
    RenderBuffer buffers[2];
    int32_t active;
    uint8_t *next_packet;
} RenderContext;

typedef struct {
    int16_t v0;
    int16_t v1;
    int16_t v2;
    int16_t v3;
    uint8_t sides;
    uint8_t shade;
} AldFace;

typedef struct {
    int32_t texture;
    int32_t uv_offset;
    int32_t uv_span;
    int32_t v_offset;
} AldMaterial;

typedef struct {
    VECTOR p;
    int32_t u;
    int32_t v;
} ClipVertex;

/* 3x3 rotation, 1.12 fixed point. */
typedef struct {
    int32_t m[3][3];
} Mat3;

/* World-to-camera transform: rows are the camera axes. */
typedef struct {
    Mat3 axis;
    AldVec3 eye;    /* 1.19.12 */
} RenderView;

typedef struct {
    int32_t material;
    int32_t r;
    int32_t g;
    int32_t b;
    int32_t emissive;
    int32_t bias;
    int32_t translucent;    /* additive POLY_F3 (slash trails) */
    int32_t single_slot;    /* every face shares the mesh centre's OT slot */
} MeshStyle;

typedef struct {
    int32_t x[3];
    int32_t y[3];
    int32_t u[3];
    int32_t v[3];
    int32_t depth;
    int32_t shade;
} ScreenTri;

/* A projected four-sided face emitted as ONE POLY_FT4/POLY_F4 (one gte_nclip
 * check) instead of two triangles (two primitives, two nclip checks).
 * Corners are stored in perimeter order (c0,c1,c2,c3); emit_quad swaps the
 * 3rd/4th corners into PS1 strip order when writing the primitive. */
typedef struct {
    int32_t x[4];
    int32_t y[4];
    int32_t u[4];
    int32_t v[4];
    int32_t depth;          /* average of the four corner depths */
    int32_t shade;
} ScreenQuad;

static RenderContext renderer;
static MATRIX identity_matrix;
static int32_t mesh_emitted;

/* Scanline profiler (Root Counter 1).  Live counters are latched in
 * flip_buffers() just before VSync and reset for the next frame, so the HUD
 * readout shows last frame's exact game_update()+render_draw() cost.  The
 * readout is on by default and SELECT toggles it (see render_profiler_poll). */
static int32_t profiler_visible = 1;
static int32_t profiler_prim_count;         /* live: packets sent this frame */
static int32_t profiler_scanlines_shown;    /* latched: CPU scanlines/frame */
static int32_t profiler_prims_shown;        /* latched: primitives/frame */
static int32_t gpu_dma_active;              /* previous flip queued GPU DMA */
static const char *monster_label;
static char area_banner[48];
/* Live mist colour: the Grey Wind on the overworld, the gate's own haze in a
 * local zone.  Updated once per frame and used both for the clear colour and
 * distance fog so geometry dissolves seamlessly into the sky. */
static int32_t mist_r = MIST_R;
static int32_t mist_g = MIST_G;
static int32_t mist_b = MIST_B;
/* Per-region Grey Wind density: fog_gain is 1.12 (256 = normal, 640 = the
 * dense Mournlands haze), fog_cull_far is the chunk cull distance.  Local
 * zones always reset these to their neutral defaults in update_zone_labels(),
 * so the local courtyard fog is unchanged by overworld exploration. */
static int32_t fog_gain = 256;
static int32_t fog_cull_far = FOG_FAR;

/* Three 64x64 16-bit textures live in VRAM below the framebuffers.  The
 * hammered-iron and worn-cloth material shares one page: iron uses the left
 * half of the texture and cloth the right half. */
static const int32_t texture_vram_x[3] = { 320, 384, 448 };
static uint16_t texture_tpage[6];
static uint16_t texture_clut[6];

/* 4-bit atlas pages.  Every page is 256x256 texels = 64 VRAM words wide and
 * lives in the right half of VRAM (x = 512..959, y = 0..255), one page per
 * 64-word column; the hero and the Hollow Sentinel each need two pages at the
 * doubled 64x128 / 80x128 frame size.  All pages of one sheet share a single
 * 16-entry CLUT on the y = 256 row, so colours cannot drift between frames
 * that live on different pages.  Layouts come from src/generated/*_atlas.h. */
#define ATLAS_PAGE_STRIDE ALD_HERO_PAGE_STRIDE
static uint16_t hero_tpage[ALD_HERO_PAGES];
static uint16_t hero_clut;
static uint16_t enemy_tpage[ALD_ENEMY_PAGES];
static uint16_t enemy_clut;
static uint16_t env_tpage;
static uint16_t env_clut;
static uint16_t fx_tpage;
static uint16_t fx_clut;
static uint16_t ui_tpage;
static uint16_t ui_clut;
static uint16_t overworld_tpage;
static uint16_t overworld_clut;
static uint16_t icons_tpage;
static uint16_t icons_clut;
static uint32_t texture_words[(TEX_SIZE * TEX_SIZE) / 2];

/* Overworld terrain: the 81x81 baked height grid becomes an SVECTOR mesh in
 * world units; per frame it is gathered chunk-by-chunk (9x9 verts each) and
 * projected with one GTE batch per chunk.  Water tiles instead sample a flat
 * y=0 grid so the sea and Lake Mirrormere stay planar. */
#define OW_VERTS (ALD_OW_GRID_N * ALD_OW_GRID_N)
#define OW_CHUNK_VERTS ((ALD_OW_CHUNK_TILES + 1) * (ALD_OW_CHUNK_TILES + 1))
static SVECTOR ow_verts[OW_VERTS];
static SVECTOR ow_flat_verts[OW_VERTS];
static SVECTOR ow_chunk_verts[OW_CHUNK_VERTS];
static SVECTOR ow_flat_chunk_verts[OW_CHUNK_VERTS];
static MeshStyle ow_biome_styles[ALD_OW_BIOME_ASH_BONE + 1];
static uint32_t ow_sxy[OW_CHUNK_VERTS];
static int32_t ow_sz[OW_CHUNK_VERTS];
static uint32_t ow_flat_sxy[OW_CHUNK_VERTS];
static int32_t ow_flat_sz[OW_CHUNK_VERTS];

/* Baked world foliage, scree and settlement silhouettes, grouped by terrain
 * chunk so the same frustum/fog cull and one GTE batch serve each chunk. */
#define OW_PROP_MAX_VERTS 12288
#define OW_PROP_MAX_FACES 8192
#define OW_PROP_CHUNKS (ALD_OW_CHUNK_N * ALD_OW_CHUNK_N)

typedef struct {
    int16_t v0;
    int16_t v1;
    int16_t v2;
    int16_t v3;
    uint8_t sides;
    uint8_t shade;
    uint8_t style;
    uint8_t pad;
} OwPropFace;

typedef struct {
    int16_t start_vert;
    int16_t vert_count;
    int16_t start_face;
    int16_t face_count;
    AldVec3 centre;
    int32_t radius;
} OwPropChunk;

static SVECTOR ow_prop_verts[OW_PROP_MAX_VERTS];
static OwPropFace ow_prop_faces[OW_PROP_MAX_FACES];
static OwPropChunk ow_prop_chunks[OW_PROP_CHUNKS];
static uint32_t ow_prop_sxy[OW_PROP_MAX_VERTS];
static int32_t ow_prop_sz[OW_PROP_MAX_VERTS];
static int32_t ow_prop_vert_count;
static int32_t ow_prop_face_count;
static int32_t ow_prop_current_chunk;
static MeshStyle ow_prop_styles[6];

static const AldMaterial materials[8] = {
    { 0, 0, 63 },   /* MAT_COBBLE: weathered flagstone */
    { 1, 0, 63 },   /* MAT_ASHLAR: dark ashlar brick */
    { 2, 0, 31 },   /* MAT_IRON: hammered iron */
    { 2, 32, 31, 0 },   /* MAT_CLOTH: worn cloth */
    { 3, 128, 63, 0 },  /* MAT_ENV_STONE: environment ashlar */
    { 3, 0, 63, 64 },   /* MAT_ENV_ARCH: environment arch trim */
    { 4, 128, 63, 0 },  /* MAT_OW_FOREST: overworld pine/forest cell */
    { 4, 0, 63, 192 }   /* MAT_OW_ROCK: overworld rock cell */
};

/* Quad corners: u is 0 or the material span, v is 0 or 63. */
static const int32_t corner_u[4] = { 0, 1, 1, 0 };
static const int32_t corner_v[4] = { 0, 0, 1, 1 };

/* Box faces list vertices so that the front side is the one facing the
 * viewer (GTE nclip > 0).  Vertex layout: 0-3 at z = -h, 4-7 at z = +h, the
 * first vertex of each ring is top-left; the bottom (y = +h) face is 3,2,6,7.
 * Tapered prisms use the same layout, so the winding is unchanged. */
static const AldFace box_faces[6] = {
    { 0, 1, 2, 3, 4, 150 },     /* -Z */
    { 4, 7, 6, 5, 4, 190 },     /* +Z */
    { 0, 3, 7, 4, 4, 135 },     /* -X */
    { 1, 5, 6, 2, 4, 175 },     /* +X */
    { 0, 4, 5, 1, 4, 235 },     /* -Y: top */
    { 3, 2, 6, 7, 4, 85 }       /* +Y: underside */
};

/* ------------------------------------------------------------------------ */
/* Packet allocation                                                        */
/* ------------------------------------------------------------------------ */

static int32_t packet_space(const RenderContext *context, size_t size) {
    const RenderBuffer *buffer = &context->buffers[context->active];
    uint8_t *end = (uint8_t *)buffer->packets + PACKET_BYTES;
    if (context->next_packet > end) {
        return 0;
    }
    return (size_t)(end - context->next_packet) >= size;
}

static void *allocate_packet(RenderContext *context, size_t size) {
    void *result;
    if (!packet_space(context, size)) {
        return NULL;
    }
    result = context->next_packet;
    context->next_packet += size;
    return result;
}

static void *allocate_primitive(RenderContext *context, int32_t ot_index, size_t size) {
    void *primitive;
    if (ot_index < 1) {
        ot_index = 1;
    }
    if (ot_index >= OT_LENGTH - 1) {
        ot_index = OT_LENGTH - 2;
    }
    primitive = allocate_packet(context, size);
    if (primitive != NULL) {
        addPrim(context->buffers[context->active].ot + ot_index, primitive);
        ++profiler_prim_count;
    }
    return primitive;
}

static int32_t depth_to_ot(int32_t depth) {
    int32_t index = depth >> 2;
    if (index < 1) {
        index = 1;
    } else if (index > OT_LENGTH - 2) {
        index = OT_LENGTH - 2;
    }
    return index;
}

static void draw_tile(
    RenderContext *context, int32_t x, int32_t y, int32_t w, int32_t h,
    int32_t slot, int32_t r, int32_t g, int32_t b
) {
    TILE *tile;
    if (w <= 0 || h <= 0) {
        return;
    }
    tile = (TILE *)allocate_primitive(context, slot, sizeof(TILE));
    if (tile == NULL) {
        return;
    }
    setTile(tile);
    setXY0(tile, x, y);
    setWH(tile, w, h);
    setRGB0(tile, r, g, b);
}

static void draw_text(
    RenderContext *context, int32_t x, int32_t y, int32_t z, const char *text
) {
    size_t needed;
    void *packet;
    int32_t count;
    if (text == NULL || *text == '\0') {
        return;
    }
    if (z < 0) {
        z = 0;
    }
    if (z >= OT_LENGTH - 1) {
        z = OT_LENGTH - 2;
    }
    count = (int32_t)strlen(text);
    needed = ((size_t)count + 1) * sizeof(SPRT_8) + sizeof(DR_TPAGE);
    if (!packet_space(context, needed)) {
        return;
    }
    packet = context->next_packet;
    context->next_packet = (uint8_t *)FntSort(
        context->buffers[context->active].ot + z, packet, x, y, text
    );
    profiler_prim_count += count;
}

static int32_t text_width(const char *text) {
    return (int32_t)strlen(text) * 8;
}

static int32_t text_center_x(const char *text) {
    return ALD_SCREEN_W / 2 - text_width(text) / 2;
}

/* addPrim inserts at the head of an OT slot, and lower slots draw later.  The
 * dark backing therefore goes in a higher slot than the fill, so the fill is
 * drawn over it. */
static void draw_bar(
    RenderContext *context, int32_t x, int32_t y, int32_t width, int32_t height,
    int32_t value, int32_t maximum, int32_t r, int32_t g, int32_t b
) {
    int32_t filled;
    if (maximum <= 0) {
        maximum = 1;
    }
    value = ald_clamp(value, 0, maximum);
    filled = (width * value) / maximum;
    draw_tile(context, x, y, width, height, HUD_BACK_SLOT, 20, 22, 28);
    if (filled > 0) {
        draw_tile(context, x, y, filled, height, HUD_FILL_SLOT, r, g, b);
    }
}

/* ------------------------------------------------------------------------ */
/* Procedural VRAM textures                                                 */
/* ------------------------------------------------------------------------ */

static uint32_t tex_hash(uint32_t x, uint32_t y, uint32_t seed) {
    uint32_t h = x * 374761393u + y * 668265263u + seed * 2246822519u;
    h = (h ^ (h >> 13)) * 1274126177u;
    return h ^ (h >> 16);
}

static int32_t tex_clamp5(int32_t value) {
    if (value < 1) {
        return 1;
    }
    if (value > 31) {
        return 31;
    }
    return value;
}

/* 15-bit BGR packing.  Channels are kept at 1 or more so no texel is the
 * fully transparent black value 0x0000. */
static uint32_t texel_pack(int32_t r, int32_t g, int32_t b) {
    return (uint32_t)(tex_clamp5(r) | (tex_clamp5(g) << 5) | (tex_clamp5(b) << 10));
}

static uint32_t texture_texel(int32_t kind, int32_t x, int32_t y) {
    uint32_t ux = (uint32_t)x;
    uint32_t uy = (uint32_t)y;

    if (kind == 0) {
        /* Weathered flagstone: staggered rows of irregular slabs. */
        int32_t row = y >> 4;
        int32_t offset = (row & 1) ? 16 : 0;
        int32_t xx = x + offset;
        int32_t cell = xx >> 5;
        int32_t lx = xx & 31;
        int32_t ly = y & 15;
        int32_t tone = 13 + (int32_t)(tex_hash((uint32_t)cell, (uint32_t)row, 7) % 9);
        int32_t noise = (int32_t)(tex_hash(ux, uy, 3) & 3) - 1;
        int32_t value = tone + noise;
        if ((tex_hash(ux >> 2, uy >> 2, 5) & 15) == 0) {
            value -= 3;
        }
        if (lx < 2 || ly < 2) {
            value = 6 + (noise > 0 ? 1 : 0);
        }
        return texel_pack(value, value, value + 1);
    }

    if (kind == 1) {
        /* Dark ashlar: coursed blocks with dark mortar and a lit ledge. */
        int32_t row = y >> 4;
        int32_t offset = (row & 1) ? 16 : 0;
        int32_t xx = x + offset;
        int32_t cell = xx >> 5;
        int32_t lx = xx & 31;
        int32_t ly = y & 15;
        int32_t tone = 15 + (int32_t)(tex_hash((uint32_t)cell, (uint32_t)row, 9) % 6);
        int32_t noise = (int32_t)(tex_hash(ux, uy, 11) & 3) - 1;
        int32_t value = tone + noise;
        if (lx == 0 || ly == 0) {
            value = 5;
        } else if (ly == 15) {
            value += 2;
        }
        return texel_pack(value + 1, value, value - 1);
    }

    if (x < 32) {
        /* Hammered iron: dimpled steel with occasional rust speckles. */
        int32_t dimple = (int32_t)(tex_hash(ux >> 1, uy >> 1, 21) & 7);
        int32_t value = 13 + dimple;
        if (dimple == 7) {
            value += 3;
        }
        if ((tex_hash(ux, uy, 23) % 37) == 0) {
            return texel_pack(value + 4, value - 2, value - 5);
        }
        return texel_pack(value - 1, value, value + 2);
    }

    {
        /* Worn cloth: a fine weave that has faded to a dull grey-brown. */
        int32_t weave = ((x ^ y) & 1) * 2;
        int32_t wear = (int32_t)(tex_hash(ux, uy, 25) & 3);
        int32_t value = 9 + weave + wear;
        return texel_pack(value + 2, value, value - 1);
    }
}

static void build_texture(int32_t kind) {
    int32_t x;
    int32_t y;
    for (y = 0; y < TEX_SIZE; ++y) {
        for (x = 0; x < TEX_SIZE; ++x) {
            uint32_t pixel = texture_texel(kind, x, y);
            uint32_t index = (uint32_t)(y * TEX_SIZE + x);
            if (index & 1) {
                texture_words[index >> 1] |= pixel << 16;
            } else {
                texture_words[index >> 1] = pixel;
            }
        }
    }
}

/* Uploads every page of one 4-bit atlas (each ATLAS_PAGE_STRIDE VRAM words
 * wide, stacked left to right in the unused right half of VRAM) plus the one
 * 16-entry CLUT all of its pages share, then fills in the tpage array and the
 * CLUT id used by polygons.  LoadImage is drained synchronously, so the next
 * upload can reuse the scratch rect. */
static void upload_atlas(
    const uint16_t *const *pages, int32_t page_count, int32_t vram_x,
    int32_t height, const uint16_t *clut, int32_t clut_x, int32_t clut_y,
    int32_t clut_count, uint16_t *tpage, uint16_t *clut_id
) {
    RECT rect;
    int32_t i;

    for (i = 0; i < page_count; ++i) {
        int32_t page_x = vram_x + i * ATLAS_PAGE_STRIDE;
        setRECT(&rect, page_x, 0, ATLAS_PAGE_STRIDE, height);
        LoadImage(&rect, (const uint32_t *)pages[i]);
        DrawSync(0);
        /* 4-bit page (tp = 0); u 0..255 runs across this page's 64 words. */
        tpage[i] = getTPage(0, 0, page_x, 0);
    }
    setRECT(&rect, clut_x, clut_y, clut_count, 1);
    LoadImage(&rect, (const uint32_t *)clut);
    DrawSync(0);
    *clut_id = getClut(clut_x, clut_y);
}

static void upload_textures(void) {
    const uint16_t *single[1];
    int32_t i;
    RECT rect;
    for (i = 0; i < 3; ++i) {
        build_texture(i);
        texture_tpage[i] = getTPage(2, 0, texture_vram_x[i], TEX_VRAM_Y);
        setRECT(&rect, texture_vram_x[i], TEX_VRAM_Y, TEX_SIZE, TEX_SIZE);
        LoadImage(&rect, texture_words);
        DrawSync(0);
    }

    /* Nine 256x256 4-bit atlas pages (tp = 0), each 64 VRAM words wide at
     * y = 0, with 16-entry CLUTs on the row at y = 256.  The hero and the
     * Hollow Sentinel own two pages each; page/CLUT coordinates and frame
     * tables are in src/generated/*_atlas.h, owned by tools/build_atlases.py. */
    upload_atlas(ald_hero_pages, ALD_HERO_PAGES, ALD_HERO_VRAM_X,
        ALD_HERO_ATLAS_H, ald_hero_clut, ALD_HERO_CLUT_X, ALD_HERO_CLUT_Y,
        ALD_HERO_CLUT_COUNT, hero_tpage, &hero_clut);
    upload_atlas(ald_enemy_pages, ALD_ENEMY_PAGES, ALD_ENEMY_VRAM_X,
        ALD_ENEMY_ATLAS_H, ald_enemy_clut, ALD_ENEMY_CLUT_X, ALD_ENEMY_CLUT_Y,
        ALD_ENEMY_CLUT_COUNT, enemy_tpage, &enemy_clut);
    single[0] = ald_environment_atlas;
    upload_atlas(single, 1, ALD_ENVIRONMENT_VRAM_X, ALD_ENVIRONMENT_ATLAS_H,
        ald_environment_clut, ALD_ENVIRONMENT_CLUT_X, ALD_ENVIRONMENT_CLUT_Y,
        ALD_ENVIRONMENT_CLUT_COUNT, &env_tpage, &env_clut);
    single[0] = ald_fx_atlas;
    upload_atlas(single, 1, ALD_FX_VRAM_X, ALD_FX_ATLAS_H,
        ald_fx_clut, ALD_FX_CLUT_X, ALD_FX_CLUT_Y, ALD_FX_CLUT_COUNT,
        &fx_tpage, &fx_clut);
    single[0] = ald_ui_atlas;
    upload_atlas(single, 1, ALD_UI_VRAM_X, ALD_UI_ATLAS_H,
        ald_ui_clut, ALD_UI_CLUT_X, ALD_UI_CLUT_Y, ALD_UI_CLUT_COUNT,
        &ui_tpage, &ui_clut);
    single[0] = ald_overworld_atlas;
    upload_atlas(single, 1, ALD_OVERWORLD_VRAM_X, ALD_OVERWORLD_ATLAS_H,
        ald_overworld_clut, ALD_OVERWORLD_CLUT_X, ALD_OVERWORLD_CLUT_Y,
        ALD_OVERWORLD_CLUT_COUNT, &overworld_tpage, &overworld_clut);
    single[0] = ald_overworld_icons_atlas;
    upload_atlas(single, 1, ALD_OVERWORLD_ICONS_VRAM_X, ALD_OVERWORLD_ICONS_ATLAS_H,
        ald_overworld_icons_clut, ALD_OVERWORLD_ICONS_CLUT_X,
        ALD_OVERWORLD_ICONS_CLUT_Y, ALD_OVERWORLD_ICONS_CLUT_COUNT,
        &icons_tpage, &icons_clut);
    /* Courtyard stonework and overworld props sample the atlas pages. */
    texture_tpage[3] = env_tpage;
    texture_clut[3] = env_clut;
    texture_tpage[4] = overworld_tpage;
    texture_clut[4] = overworld_clut;
}

/* ------------------------------------------------------------------------ */
/* Matrices                                                                 */
/* ------------------------------------------------------------------------ */

/* Explicit stores instead of memset: these run per actor per frame. */
static void mat_identity(Mat3 *m) {
    m->m[0][0] = ALD_ONE; m->m[0][1] = 0;       m->m[0][2] = 0;
    m->m[1][0] = 0;       m->m[1][1] = ALD_ONE; m->m[1][2] = 0;
    m->m[2][0] = 0;       m->m[2][1] = 0;       m->m[2][2] = ALD_ONE;
}

/* out must not alias a or b. */
static void mat_mul(const Mat3 *a, const Mat3 *b, Mat3 *out) {
    int32_t i;
    int32_t j;
    for (i = 0; i < 3; ++i) {
        for (j = 0; j < 3; ++j) {
            out->m[i][j] = (a->m[i][0] * b->m[0][j] +
                            a->m[i][1] * b->m[1][j] +
                            a->m[i][2] * b->m[2][j]) >> 12;
        }
    }
}

static void mat_vec(const Mat3 *m, const int32_t v[3], int32_t out[3]) {
    int32_t i;
    for (i = 0; i < 3; ++i) {
        out[i] = (m->m[i][0] * v[0] + m->m[i][1] * v[1] + m->m[i][2] * v[2]) >> 12;
    }
}

static void mat_rot_x(Mat3 *m, int32_t angle) {
    int32_t s = isin(angle);
    int32_t c = icos(angle);
    m->m[0][0] = ALD_ONE; m->m[0][1] = 0; m->m[0][2] = 0;
    m->m[1][0] = 0;       m->m[1][1] = c; m->m[1][2] = -s;
    m->m[2][0] = 0;       m->m[2][1] = s; m->m[2][2] = c;
}

static void mat_rot_y(Mat3 *m, int32_t angle) {
    int32_t s = isin(angle);
    int32_t c = icos(angle);
    m->m[0][0] = c;       m->m[0][1] = 0;       m->m[0][2] = s;
    m->m[1][0] = 0;       m->m[1][1] = ALD_ONE; m->m[1][2] = 0;
    m->m[2][0] = -s;      m->m[2][1] = 0;       m->m[2][2] = c;
}

static void mat_rot_z(Mat3 *m, int32_t angle) {
    int32_t s = isin(angle);
    int32_t c = icos(angle);
    m->m[0][0] = c;       m->m[0][1] = -s;      m->m[0][2] = 0;
    m->m[1][0] = s;       m->m[1][1] = c;       m->m[1][2] = 0;
    m->m[2][0] = 0;       m->m[2][1] = 0;       m->m[2][2] = ALD_ONE;
}

/* Yaw is applied last (outermost), so pitch and roll are about the object's
 * own axes.  Positive pitch tips +Z up; positive roll turns +X toward +Y. */
static void mat_from_euler(Mat3 *m, int32_t yaw, int32_t pitch, int32_t roll) {
    Mat3 ry;
    Mat3 rx;
    Mat3 rz;
    Mat3 tmp;
    mat_rot_y(&ry, yaw);
    mat_rot_x(&rx, pitch);
    mat_rot_z(&rz, roll);
    mat_mul(&rx, &rz, &tmp);
    mat_mul(&ry, &tmp, m);
}

/* ------------------------------------------------------------------------ */
/* Camera                                                                   */
/* ------------------------------------------------------------------------ */

static void cross_vector(const VECTOR *a, const VECTOR *b, VECTOR *out) {
    out->vx = ((a->vy * b->vz) - (a->vz * b->vy)) >> 12;
    out->vy = ((a->vz * b->vx) - (a->vx * b->vz)) >> 12;
    out->vz = ((a->vx * b->vy) - (a->vy * b->vx)) >> 12;
}

/* Right-handed look-at in PS1 screen convention: camera +X is world +X
 * (right), camera +Y is world +Y (down, so world -Y is up), camera +Z is the
 * forward direction.  Rows are the camera axes, so the rotation is proper
 * (no mirroring).  Down is never parallel to forward: the camera sits a
 * non-zero horizontal distance from the player. */
static void make_view(RenderView *view, const AldVec3 *eye, const AldVec3 *at) {
    VECTOR forward;
    VECTOR down;
    VECTOR z_vec;
    VECTOR x_vec;
    VECTOR side;
    VECTOR up;
    SVECTOR z_axis;
    SVECTOR x_axis;
    SVECTOR y_axis;

    /* 1/16-unit resolution keeps the view direction smooth. */
    forward.vx = (at->x - eye->x) >> 8;
    forward.vy = (at->y - eye->y) >> 8;
    forward.vz = (at->z - eye->z) >> 8;
    if (forward.vx == 0 && forward.vy == 0 && forward.vz == 0) {
        forward.vz = ONE;
    }
    VectorNormalS(&forward, &z_axis);
    z_vec.vx = z_axis.vx;
    z_vec.vy = z_axis.vy;
    z_vec.vz = z_axis.vz;

    down.vx = 0;
    down.vy = ONE;
    down.vz = 0;
    cross_vector(&down, &z_vec, &side);
    VectorNormalS(&side, &x_axis);
    x_vec.vx = x_axis.vx;
    x_vec.vy = x_axis.vy;
    x_vec.vz = x_axis.vz;

    cross_vector(&z_vec, &x_vec, &up);
    VectorNormalS(&up, &y_axis);

    view->axis.m[0][0] = x_axis.vx;
    view->axis.m[0][1] = x_axis.vy;
    view->axis.m[0][2] = x_axis.vz;
    view->axis.m[1][0] = y_axis.vx;
    view->axis.m[1][1] = y_axis.vy;
    view->axis.m[1][2] = y_axis.vz;
    view->axis.m[2][0] = z_axis.vx;
    view->axis.m[2][1] = z_axis.vy;
    view->axis.m[2][2] = z_axis.vz;
    view->eye = *eye;
}

/* World position (1.19.12) to camera-space units.  Offsets are scaled to 1/64
 * unit first so the 1.12 axis multiply stays inside 32 bits. */
static void view_offset(const RenderView *view, const AldVec3 *pos, int32_t out[3]) {
    int32_t dx = (pos->x - view->eye.x) >> 6;
    int32_t dy = (pos->y - view->eye.y) >> 6;
    int32_t dz = (pos->z - view->eye.z) >> 6;
    int32_t i;
    for (i = 0; i < 3; ++i) {
        out[i] = (view->axis.m[i][0] * dx + view->axis.m[i][1] * dy +
                  view->axis.m[i][2] * dz) >> 18;
    }
}

/* ------------------------------------------------------------------------ */
/* Shading                                                                  */
/* ------------------------------------------------------------------------ */

static int32_t outside_screen(const ScreenTri *tri) {
    int32_t common = 15;
    int32_t min_x = tri->x[0];
    int32_t max_x = tri->x[0];
    int32_t min_y = tri->y[0];
    int32_t max_y = tri->y[0];
    int32_t i;
    for (i = 0; i < 3; ++i) {
        int32_t code = 0;
        if (tri->x[i] < 0) {
            code |= 1;
        } else if (tri->x[i] >= ALD_SCREEN_W) {
            code |= 2;
        }
        if (tri->y[i] < 0) {
            code |= 4;
        } else if (tri->y[i] >= ALD_SCREEN_H) {
            code |= 8;
        }
        common &= code;
        if (tri->x[i] < min_x) {
            min_x = tri->x[i];
        }
        if (tri->x[i] > max_x) {
            max_x = tri->x[i];
        }
        if (tri->y[i] < min_y) {
            min_y = tri->y[i];
        }
        if (tri->y[i] > max_y) {
            max_y = tri->y[i];
        }
    }
    /* The GPU silently drops polygons wider than 1023 or taller than 511. */
    return common != 0 || (max_x - min_x) > 1023 || (max_y - min_y) > 511;
}

/* Division-free: light is (tint * shade) >> 8, and the mist blend is a
 * 0..256 weight built from the distance with a shift.  For textured polygons
 * the tint modulates the texel, so blending toward the mist colour darkens
 * them to (roughly) the mist colour as well. */
static void fog_shade(
    int32_t distance, int32_t shade, int32_t emissive,
    int32_t base_r, int32_t base_g, int32_t base_b,
    uint8_t *out_r, uint8_t *out_g, uint8_t *out_b
) {
    int32_t fog = 0;
    int32_t r = (base_r * shade) >> 8;
    int32_t g = (base_g * shade) >> 8;
    int32_t b = (base_b * shade) >> 8;

    if (distance > FOG_NEAR) {
        fog = (((distance - FOG_NEAR) >> FOG_SHIFT) * fog_gain) >> 8;
        if (fog > FOG_MAX) {
            fog = FOG_MAX;
        }
        if (emissive) {
            fog >>= 2;
        }
    }
    r += ((mist_r - r) * fog) >> 8;
    g += ((mist_g - g) * fog) >> 8;
    b += ((mist_b - b) * fog) >> 8;
    *out_r = (uint8_t)ald_clamp(r, 0, 255);
    *out_g = (uint8_t)ald_clamp(g, 0, 255);
    *out_b = (uint8_t)ald_clamp(b, 0, 255);
}

static MeshStyle make_style(
    int32_t material, int32_t r, int32_t g, int32_t b,
    int32_t emissive, int32_t bias
) {
    MeshStyle style;
    style.material = material;
    style.r = r;
    style.g = g;
    style.b = b;
    style.emissive = emissive;
    style.bias = bias;
    style.translucent = 0;
    style.single_slot = 0;
    return style;
}

#define GLOW(r, g, b) make_style(MAT_NONE, (r), (g), (b), 1, BIAS_NONE)

/* ------------------------------------------------------------------------ */
/* Near-plane clipping (only for the rare polygon that crosses the plane)   */
/* ------------------------------------------------------------------------ */

static int32_t interpolate_coordinate(int32_t start, int32_t end, int32_t amount) {
    int64_t delta = (int64_t)end - start;
    return start + (int32_t)((delta * amount) / ONE);
}

/* Sutherland-Hodgman clip against the near plane.  UVs are carried along so
 * textured polygons stay correct after clipping. */
static int32_t clip_near_polygon(
    const ClipVertex *input, int32_t count, ClipVertex *output
) {
    int32_t output_count = 0;
    int32_t i;

    for (i = 0; i < count; ++i) {
        const ClipVertex *current = &input[i];
        const ClipVertex *next = &input[(i + 1) % count];
        int32_t current_inside = current->p.vz >= NEAR_CLIP;
        int32_t next_inside = next->p.vz >= NEAR_CLIP;

        if (current_inside) {
            output[output_count++] = *current;
        }
        if (current_inside != next_inside) {
            int64_t numerator = (int64_t)(NEAR_CLIP - current->p.vz) * ONE;
            int64_t denominator = (int64_t)next->p.vz - current->p.vz;
            int32_t amount = (int32_t)(numerator / denominator);
            ClipVertex *intersection = &output[output_count++];

            intersection->p.vx = interpolate_coordinate(current->p.vx, next->p.vx, amount);
            intersection->p.vy = interpolate_coordinate(current->p.vy, next->p.vy, amount);
            intersection->p.vz = NEAR_CLIP;
            intersection->u = interpolate_coordinate(current->u, next->u, amount);
            intersection->v = interpolate_coordinate(current->v, next->v, amount);
        }
    }
    return output_count;
}

/* ------------------------------------------------------------------------ */
/* Primitive emission                                                       */
/* ------------------------------------------------------------------------ */

/* Returns 0 only when the packet buffer is full. */
static int32_t emit_triangle(
    const MeshStyle *style, int32_t forced_slot, const ScreenTri *tri
) {
    RenderContext *context = &renderer;
    int32_t ot_index;
    uint8_t r;
    uint8_t g;
    uint8_t b;

    if (outside_screen(tri)) {
        return 1;
    }
    ot_index = style->single_slot ?
        forced_slot : depth_to_ot(tri->depth + style->bias);
    fog_shade(
        tri->depth, tri->shade, style->emissive,
        style->r, style->g, style->b, &r, &g, &b
    );

    if (style->material >= 0) {
        POLY_FT3 *polygon = (POLY_FT3 *)allocate_primitive(
            context, ot_index, sizeof(POLY_FT3)
        );
        if (polygon == NULL) {
            return 0;
        }
        setPolyFT3(polygon);
        setRGB0(polygon, r, g, b);
        setXY3(
            polygon,
            tri->x[0], tri->y[0], tri->x[1], tri->y[1], tri->x[2], tri->y[2]
        );
        setUV3(
            polygon,
            tri->u[0], tri->v[0], tri->u[1], tri->v[1], tri->u[2], tri->v[2]
        );
        polygon->tpage = texture_tpage[materials[style->material].texture];
        polygon->clut = texture_clut[materials[style->material].texture];
    } else {
        POLY_F3 *polygon = (POLY_F3 *)allocate_primitive(
            context, ot_index, sizeof(POLY_F3)
        );
        if (polygon == NULL) {
            return 0;
        }
        setPolyF3(polygon);
        setRGB0(polygon, r, g, b);
        setXY3(
            polygon,
            tri->x[0], tri->y[0], tri->x[1], tri->y[1], tri->x[2], tri->y[2]
        );
        if (style->translucent) {
            setSemiTrans(polygon, 1);
        }
    }
    ++mesh_emitted;
    return 1;
}

/* Same screen rejection as outside_screen(), for a four-corner face. */
static int32_t outside_screen_quad(const ScreenQuad *quad) {
    int32_t common = 15;
    int32_t min_x = quad->x[0];
    int32_t max_x = quad->x[0];
    int32_t min_y = quad->y[0];
    int32_t max_y = quad->y[0];
    int32_t i;
    for (i = 0; i < 4; ++i) {
        int32_t code = 0;
        if (quad->x[i] < 0) {
            code |= 1;
        } else if (quad->x[i] >= ALD_SCREEN_W) {
            code |= 2;
        }
        if (quad->y[i] < 0) {
            code |= 4;
        } else if (quad->y[i] >= ALD_SCREEN_H) {
            code |= 8;
        }
        common &= code;
        if (quad->x[i] < min_x) {
            min_x = quad->x[i];
        }
        if (quad->x[i] > max_x) {
            max_x = quad->x[i];
        }
        if (quad->y[i] < min_y) {
            min_y = quad->y[i];
        }
        if (quad->y[i] > max_y) {
            max_y = quad->y[i];
        }
    }
    /* The GPU silently drops polygons wider than 1023 or taller than 511. */
    return common != 0 || (max_x - min_x) > 1023 || (max_y - min_y) > 511;
}

/* Emits one POLY_FT4 (textured) or POLY_F4 (flat) primitive for a projected
 * quad.  Returns 0 only when the packet buffer is full.
 *
 * PS1 quad primitives use strip (Z) order -- top-left, top-right,
 * bottom-left, bottom-right -- NOT the perimeter loop order (c0,c1,c2,c3)
 * that ScreenQuad is stored in.  The 3rd/4th corners are therefore swapped
 * in setXY4/setUV4 below: corners are written (c0,c1,c3,c2) with their UVs
 * following the same swap.  Writing perimeter order twists every quad into
 * a bow-tie and flips/shears its texture. */
static int32_t emit_quad(
    const MeshStyle *style, int32_t forced_slot, const AldMaterial *mat,
    const ScreenQuad *quad
) {
    RenderContext *context = &renderer;
    int32_t ot_index;
    uint8_t r;
    uint8_t g;
    uint8_t b;

    if (outside_screen_quad(quad)) {
        return 1;
    }
    ot_index = style->single_slot ?
        forced_slot : depth_to_ot(quad->depth + style->bias);
    fog_shade(
        quad->depth, quad->shade, style->emissive,
        style->r, style->g, style->b, &r, &g, &b
    );

    if (style->material >= 0) {
        POLY_FT4 *polygon = (POLY_FT4 *)allocate_primitive(
            context, ot_index, sizeof(POLY_FT4)
        );
        if (polygon == NULL) {
            return 0;
        }
        setPolyFT4(polygon);
        setRGB0(polygon, r, g, b);
        setXY4(
            polygon,
            quad->x[0], quad->y[0], quad->x[1], quad->y[1],
            quad->x[3], quad->y[3], quad->x[2], quad->y[2]
        );
        /* UVs are texel coordinates in the material's page: the cell offset
         * (uv_offset / v_offset) plus the 0..63 face span, so at most 255. */
        setUV4(
            polygon,
            quad->u[0], quad->v[0], quad->u[1], quad->v[1],
            quad->u[3], quad->v[3], quad->u[2], quad->v[2]
        );
        /* Procedural pages are 15-bit direct colour (clut 0); the environment
         * page is 4-bit and carries its own CLUT. */
        polygon->tpage = texture_tpage[mat->texture];
        polygon->clut = texture_clut[mat->texture];
    } else {
        POLY_F4 *polygon = (POLY_F4 *)allocate_primitive(
            context, ot_index, sizeof(POLY_F4)
        );
        if (polygon == NULL) {
            return 0;
        }
        setPolyF4(polygon);
        setRGB0(polygon, r, g, b);
        /* Same strip-order swap as POLY_FT4 above: (c0,c1,c3,c2). */
        setXY4(
            polygon,
            quad->x[0], quad->y[0], quad->x[1], quad->y[1],
            quad->x[3], quad->y[3], quad->x[2], quad->y[2]
        );
        if (style->translucent) {
            setSemiTrans(polygon, 1);
        }
    }
    ++mesh_emitted;
    return 1;
}

/* A four-sided face whose corners were projected by the GTE: ONE emit and ONE
 * gte_nclip check (on the first corner triangle, which shares the quad's
 * winding) instead of two POLY_FT3 primitives with two nclip checks.  The OT
 * depth is the four-corner average, a shift instead of a division.
 *
 * UVs are assigned by corner *position* (0..3) below, never by vertex index,
 * so callers that share vertices across faces/tiles (the floor grid) still
 * sample local page UVs u,v in [0,63] on every quad -- never i*64 across
 * tiles, which would spill past the 64x64 page at u >= 64 / v >= 64. */
static int32_t emit_projected_quad(
    const MeshStyle *style, int32_t forced_slot, const AldMaterial *mat,
    const uint32_t *sxy, const int32_t *sz,
    int32_t i0, int32_t i1, int32_t i2, int32_t i3, int32_t shade
) {
    ScreenQuad quad;
    int32_t visible;
    int32_t indices[4];
    int32_t p;

    indices[0] = i0;
    indices[1] = i1;
    indices[2] = i2;
    indices[3] = i3;

    gte_ldsxy3(sxy[i0], sxy[i1], sxy[i2]);
    gte_nclip();
    gte_stopz(&visible);
    if (visible <= 0) {
        return 1;
    }

    for (p = 0; p < 4; ++p) {
        quad.x[p] = (int16_t)(sxy[indices[p]] & 0xFFFF);
        quad.y[p] = (int16_t)(sxy[indices[p]] >> 16);
        quad.u[p] = mat->uv_offset + (corner_u[p] ? mat->uv_span : 0);
        quad.v[p] = mat->v_offset + (corner_v[p] ? 63 : 0);
    }
    quad.depth = (sz[i0] + sz[i1] + sz[i2] + sz[i3]) >> 2;
    quad.shade = shade;
    return emit_quad(style, forced_slot, mat, &quad);
}

/* A triangle whose three vertices were projected by the GTE for this mesh and
 * all lie in front of the near plane.  NCLIP rejects back faces in hardware. */
static int32_t emit_projected_triangle(
    const MeshStyle *style, int32_t forced_slot, const AldMaterial *mat,
    const uint32_t *sxy, const int32_t *sz,
    const int32_t *indices, int32_t c0, int32_t c1, int32_t c2, int32_t shade
) {
    ScreenTri tri;
    int32_t visible;
    int32_t a = indices[c0];
    int32_t b = indices[c1];
    int32_t c = indices[c2];

    gte_ldsxy3(sxy[a], sxy[b], sxy[c]);
    gte_nclip();
    gte_stopz(&visible);
    if (visible <= 0) {
        return 1;
    }

    tri.x[0] = (int16_t)(sxy[a] & 0xFFFF);
    tri.y[0] = (int16_t)(sxy[a] >> 16);
    tri.x[1] = (int16_t)(sxy[b] & 0xFFFF);
    tri.y[1] = (int16_t)(sxy[b] >> 16);
    tri.x[2] = (int16_t)(sxy[c] & 0xFFFF);
    tri.y[2] = (int16_t)(sxy[c] >> 16);
    tri.u[0] = mat->uv_offset + (corner_u[c0] ? mat->uv_span : 0);
    tri.v[0] = mat->v_offset + (corner_v[c0] ? 63 : 0);
    tri.u[1] = mat->uv_offset + (corner_u[c1] ? mat->uv_span : 0);
    tri.v[1] = mat->v_offset + (corner_v[c1] ? 63 : 0);
    tri.u[2] = mat->uv_offset + (corner_u[c2] ? mat->uv_span : 0);
    tri.v[2] = mat->v_offset + (corner_v[c2] ? 63 : 0);
    tri.depth = (sz[a] + sz[b] + sz[c]) / 3;
    tri.shade = shade;
    return emit_triangle(style, forced_slot, &tri);
}

/* Slow path for a face that crosses the near plane: transform its vertices on
 * the CPU with the mesh matrix, clip, then project the clipped polygon through
 * the GTE with an identity matrix. */
static int32_t emit_clipped_face(
    const MeshStyle *style, int32_t forced_slot, const AldMaterial *mat,
    const MATRIX *mv, const SVECTOR *vertices,
    const int32_t *indices, int32_t count, int32_t shade
) {
    ClipVertex input[4];
    ClipVertex clipped[MAX_CLIP];
    SVECTOR projection[MAX_CLIP];
    int32_t clipped_count;
    int32_t j;

    for (j = 0; j < count; ++j) {
        const SVECTOR *v = &vertices[indices[j]];
        input[j].p.vx = ((mv->m[0][0] * v->vx + mv->m[0][1] * v->vy +
                          mv->m[0][2] * v->vz) >> 12) + mv->t[0];
        input[j].p.vy = ((mv->m[1][0] * v->vx + mv->m[1][1] * v->vy +
                          mv->m[1][2] * v->vz) >> 12) + mv->t[1];
        input[j].p.vz = ((mv->m[2][0] * v->vx + mv->m[2][1] * v->vy +
                          mv->m[2][2] * v->vz) >> 12) + mv->t[2];
        input[j].u = mat->uv_offset + (corner_u[j] ? mat->uv_span : 0);
        input[j].v = mat->v_offset + (corner_v[j] ? 63 : 0);
    }

    clipped_count = clip_near_polygon(input, count, clipped);
    if (clipped_count < 3) {
        return 1;
    }
    for (j = 0; j < clipped_count; ++j) {
        projection[j].vx = (int16_t)ald_clamp(clipped[j].p.vx, -32767, 32767);
        projection[j].vy = (int16_t)ald_clamp(clipped[j].p.vy, -32767, 32767);
        projection[j].vz = (int16_t)ald_clamp(clipped[j].p.vz, -32767, 32767);
        projection[j].pad = 0;
    }

    /* Vertices are already in camera space: project with an identity matrix. */
    gte_SetRotMatrix(&identity_matrix);
    gte_SetTransMatrix(&identity_matrix);

    /* Fan triangulation: convex polygons keep their winding. */
    for (j = 1; j + 1 < clipped_count; ++j) {
        ScreenTri tri;
        DVECTOR points[3];
        int32_t depths[3];
        int32_t visible;

        gte_ldv3(&projection[0], &projection[j], &projection[j + 1]);
        gte_rtpt();
        gte_nclip();
        gte_stopz(&visible);
        if (visible <= 0) {
            continue;
        }
        gte_stsz3(&depths[0], &depths[1], &depths[2]);
        gte_stsxy3(&points[0], &points[1], &points[2]);
        if (depths[0] <= 0 || depths[1] <= 0 || depths[2] <= 0) {
            continue;
        }
        tri.x[0] = points[0].vx;
        tri.y[0] = points[0].vy;
        tri.x[1] = points[1].vx;
        tri.y[1] = points[1].vy;
        tri.x[2] = points[2].vx;
        tri.y[2] = points[2].vy;
        tri.u[0] = clipped[0].u;
        tri.v[0] = clipped[0].v;
        tri.u[1] = clipped[j].u;
        tri.v[1] = clipped[j].v;
        tri.u[2] = clipped[j + 1].u;
        tri.v[2] = clipped[j + 1].v;
        tri.depth = (depths[0] + depths[1] + depths[2]) / 3;
        tri.shade = shade;
        if (!emit_triangle(style, forced_slot, &tri)) {
            return 0;
        }
    }
    return 1;
}

/* Projects count world-space vertices (already at sxy+base) through the GTE
 * matrix currently loaded: gte_rtpt in triples, then gte_rtps singles for the
 * 0..2 vertex tail, so e.g. the 121-vertex floor grid costs exactly 40
 * gte_rtpt calls plus one gte_rtps. */
static void project_batch(
    const SVECTOR *vertices, int32_t count, int32_t base,
    uint32_t *sxy, int32_t *sz
) {
    int32_t i = 0;
    for (; i + 2 < count; i += 3) {
        gte_ldv3(&vertices[i], &vertices[i + 1], &vertices[i + 2]);
        gte_rtpt();
        gte_stsxy3(&sxy[base + i], &sxy[base + i + 1], &sxy[base + i + 2]);
        gte_stsz3(&sz[base + i], &sz[base + i + 1], &sz[base + i + 2]);
    }
    for (; i < count; ++i) {
        gte_ldv0(&vertices[i]);
        gte_rtps();
        gte_stsxy(&sxy[base + i]);
        gte_stsz(&sz[base + i]);
    }
}

/* ------------------------------------------------------------------------ */
/* Mesh drawing: the hardware transform pipeline                            */
/* ------------------------------------------------------------------------ */

/* The object's rotation and position are folded into the camera transform on
 * the CPU once per mesh (one matrix product), loaded into the GTE, and then
 * RTPT transforms and projects the raw object-space vertices in hardware, three
 * at a time.  NCLIP culls back faces.
 *
 * Before any of that, the mesh centre is put into view space and the whole
 * mesh is skipped when it is behind the camera, beyond the fog, or outside a
 * wide side frustum. */
static void draw_mesh(
    const RenderView *view, const SVECTOR *vertices, int32_t vertex_count,
    const AldFace *faces, int32_t face_count,
    const Mat3 *rotation, const AldVec3 *position, const MeshStyle *style
) {
    const AldMaterial *mat = &materials[style->material >= 0 ? style->material : 0];
    int32_t center[3];
    int32_t forced_slot = 0;
    int32_t ok = 1;
    MATRIX mv;
    uint32_t sxy[MAX_VERTS + 2];
    int32_t sz[MAX_VERTS + 2];
    int32_t i;
    int32_t j;
    int32_t f;

    view_offset(view, position, center);
    if (center[2] < -CULL_BEHIND || center[2] > FOG_FAR ||
        ald_abs(center[0]) > center[2] + CULL_SIDE) {
        return;
    }

    for (i = 0; i < 3; ++i) {
        for (j = 0; j < 3; ++j) {
            if (rotation != NULL) {
                mv.m[i][j] = (int16_t)((view->axis.m[i][0] * rotation->m[0][j] +
                                        view->axis.m[i][1] * rotation->m[1][j] +
                                        view->axis.m[i][2] * rotation->m[2][j]) >> 12);
            } else {
                mv.m[i][j] = (int16_t)view->axis.m[i][j];
            }
        }
        mv.t[i] = center[i];
    }
    gte_SetRotMatrix(&mv);
    gte_SetTransMatrix(&mv);

    for (i = 0; i < vertex_count; i += 3) {
        const SVECTOR *v0 = &vertices[i];
        const SVECTOR *v1 = &vertices[(i + 1 < vertex_count) ? i + 1 : vertex_count - 1];
        const SVECTOR *v2 = &vertices[(i + 2 < vertex_count) ? i + 2 : vertex_count - 1];
        gte_ldv3(v0, v1, v2);
        gte_rtpt();
        gte_stsxy3(&sxy[i], &sxy[i + 1], &sxy[i + 2]);
        gte_stsz3(&sz[i], &sz[i + 1], &sz[i + 2]);
    }

    if (style->single_slot) {
        forced_slot = depth_to_ot(center[2] + style->bias);
    }
    mesh_emitted = 0;

    for (f = 0; ok && f < face_count; ++f) {
        const AldFace *face = &faces[f];
        int32_t indices[4];
        int32_t count = face->sides == 3 ? 3 : 4;
        int32_t in_front = 0;

        indices[0] = face->v0;
        indices[1] = face->v1;
        indices[2] = face->v2;
        indices[3] = face->v3;
        for (j = 0; j < count; ++j) {
            if (sz[indices[j]] >= NEAR_CLIP) {
                ++in_front;
            }
        }

        if (in_front == count) {
            if (count == 4) {
                /* One POLY_FT4/POLY_F4 + one nclip for the whole face. */
                ok = emit_projected_quad(
                    style, forced_slot, mat, sxy, sz,
                    indices[0], indices[1], indices[2], indices[3], face->shade
                );
            } else {
                ok = emit_projected_triangle(
                    style, forced_slot, mat, sxy, sz, indices, 0, 1, 2, face->shade
                );
            }
        } else if (in_front > 0) {
            ok = emit_clipped_face(
                style, forced_slot, mat, &mv, vertices, indices, count, face->shade
            );
        }
    }

    /* Additive blending is a draw-mode packet.  Inserted after the polygons in
     * the same slot, it executes immediately before them. */
    if (style->translucent && style->single_slot && mesh_emitted > 0) {
        DR_TPAGE *mode = (DR_TPAGE *)allocate_primitive(
            &renderer, forced_slot, sizeof(DR_TPAGE)
        );
        if (mode != NULL) {
            setDrawTPage(mode, 1, 1, getTPage(0, 1, 0, 0));
        }
    }
}

/* Eight-vertex frustum: the top ring (y = -hy) and the bottom ring (y = +hy)
 * have their own half-extents.  Equal rings make a plain box. */
static void draw_prism_at(
    const RenderView *view, const AldVec3 *position, const Mat3 *rotation,
    int32_t tx, int32_t tz, int32_t bx, int32_t bz, int32_t hy,
    const MeshStyle *style
) {
    SVECTOR vertices[8];
    int32_t i;

    vertices[0].vx = -tx; vertices[0].vy = -hy; vertices[0].vz = -tz;
    vertices[1].vx =  tx; vertices[1].vy = -hy; vertices[1].vz = -tz;
    vertices[2].vx =  bx; vertices[2].vy =  hy; vertices[2].vz = -bz;
    vertices[3].vx = -bx; vertices[3].vy =  hy; vertices[3].vz = -bz;
    vertices[4].vx = -tx; vertices[4].vy = -hy; vertices[4].vz =  tz;
    vertices[5].vx =  tx; vertices[5].vy = -hy; vertices[5].vz =  tz;
    vertices[6].vx =  bx; vertices[6].vy =  hy; vertices[6].vz =  bz;
    vertices[7].vx = -bx; vertices[7].vy =  hy; vertices[7].vz =  bz;
    for (i = 0; i < 8; ++i) {
        vertices[i].pad = 0;
    }
    draw_mesh(view, vertices, 8, box_faces, 6, rotation, position, style);
}

/* Prism at a whole-unit position with Euler angles. */
static void draw_prism(
    const RenderView *view, int32_t x, int32_t y, int32_t z,
    int32_t yaw, int32_t pitch, int32_t roll,
    int32_t tx, int32_t tz, int32_t bx, int32_t bz, int32_t hy,
    MeshStyle style
) {
    AldVec3 position;
    Mat3 rotation;
    position.x = ALD_FX(x);
    position.y = ALD_FX(y);
    position.z = ALD_FX(z);
    if (yaw != 0 || pitch != 0 || roll != 0) {
        mat_from_euler(&rotation, yaw, pitch, roll);
        draw_prism_at(view, &position, &rotation, tx, tz, bx, bz, hy, &style);
    } else {
        draw_prism_at(view, &position, NULL, tx, tz, bx, bz, hy, &style);
    }
}

static void draw_box(
    const RenderView *view, int32_t x, int32_t y, int32_t z,
    int32_t yaw, int32_t pitch, int32_t roll,
    int32_t hx, int32_t hy, int32_t hz, MeshStyle style
) {
    draw_prism(view, x, y, z, yaw, pitch, roll, hx, hz, hx, hz, hy, style);
}

/* Batched world->camera matrix for static geometry: rotation is the view
 * axes and translation is the view transform of the world origin (-R*eye),
 * loaded once per batch instead of once per box/tile. */
static void make_view_matrix(const RenderView *view, MATRIX *mv) {
    AldVec3 origin;
    int32_t t[3];
    int32_t i;
    int32_t j;

    origin.x = 0;
    origin.y = 0;
    origin.z = 0;
    view_offset(view, &origin, t);
    for (i = 0; i < 3; ++i) {
        for (j = 0; j < 3; ++j) {
            mv->m[i][j] = (int16_t)view->axis.m[i][j];
        }
        mv->t[i] = t[i];
    }
}

/* Shared courtyard floor grid, baked once in render_init(): 11x11 = 121
 * world-space vertices shared by all 100 flagstones.  Per frame the 121
 * vertices are projected in a single batch (40 gte_rtpt calls + one tail)
 * and the 100 POLY_FT4 quads are emitted directly: previously this was 100
 * draw_mesh calls, 400 vertex transforms and 200 POLY_FT3 triangles.  Tile
 * tone/shade were recomputed per tile per frame; they are baked here too. */
static SVECTOR floor_grid_verts[FLOOR_VERT_COUNT];
static MeshStyle floor_tile_styles[FLOOR_TILE_COUNT];
static uint8_t floor_tile_shades[FLOOR_TILE_COUNT];
static uint8_t floor_tile_cell[FLOOR_TILE_COUNT];    /* environment column */
static uint32_t floor_sxy[FLOOR_VERT_COUNT];
static int32_t floor_sz[FLOOR_VERT_COUNT];

static void build_floor_grid(void) {
    int32_t i;
    int32_t j;

    for (j = 0; j < FLOOR_GRID_N; ++j) {
        for (i = 0; i < FLOOR_GRID_N; ++i) {
            SVECTOR *vertex = &floor_grid_verts[j * FLOOR_GRID_N + i];
            vertex->vx = (int16_t)(-ARENA_EDGE + i * TILE_SIZE);
            vertex->vy = -1;
            vertex->vz = (int16_t)(-ARENA_EDGE + j * TILE_SIZE);
            vertex->pad = 0;
        }
    }
    for (j = 0; j < TILE_COUNT; ++j) {
        for (i = 0; i < TILE_COUNT; ++i) {
            int32_t tone = 118 + (((i * 5) + (j * 3)) & 7) * 2;
            int32_t shade = 214 + (((i * 7) ^ (j * 11)) & 31);
            int32_t tile = j * TILE_COUNT + i;
            floor_tile_styles[tile] = make_style(
                MAT_COBBLE, tone, tone, tone + 4, 0, BIAS_FLOOR
            );
            floor_tile_shades[tile] = (uint8_t)shade;
            /* Alternate the two flagstone cells of the environment floor row.
             * The cell INDEX is baked here; emit_floor_tile turns it into the
             * exact sub-tile UV bounds. */
            floor_tile_cell[tile] = (uint8_t)(((i ^ j) & 1) ?
                ALD_ENVIRONMENT_COL_FLAGSTONE_B :
                ALD_ENVIRONMENT_COL_FLAGSTONE_A);
        }
    }
}

/* Emits one courtyard floor tile as a single POLY_FT4 in PS1 strip (Z)
 * order.  Corners are named by grid indices -- v00 = (i,j), v10 = (i+1,j),
 * v01 = (i,j+1), v11 = (i+1,j+1) -- and are written to the primitive in
 * Z-order (v00, v10, v01, v11), NOT perimeter order (v00, v10, v11, v01),
 * which would twist the tile into a bow-tie.  UVs follow the same Z-order --
 * TL, TR, BL, BR -- and are the EXACT sub-tile bounds of the flagstone cell
 * inside the 64x64 environment cell:
 *
 *     TL (u0, v0)      TR (u1, v0)
 *     BL (u0, v1)      BR (u1, v1)
 *
 * with (u0, v0) = (CELL_U(col), CELL_V(row)) and (u1, v1) =
 * (u0 + CELL_W - 1, v0 + CELL_H - 1).  u runs along grid i and v along grid
 * j, the quad samples every texel of the cell exactly once (no i*64 stride
 * that would run past the page) and the corners are never swapped a second
 * time, so there is zero shear and zero stretching.
 *
 * This path is deliberately separate from emit_quad(): mesh faces arrive
 * in perimeter order and are swapped there at emission, while floor
 * corners go to setXY4/setUV4 in Z-order directly (swapping again would
 * re-twist them, and the generic corner-position UVs would map u along
 * j instead of i).  Front-face culling uses the (v00, v01, v11) triangle:
 * the winding that faces a camera above the floor, as in the original
 * per-tile floor quads.  The caller guarantees every corner is at or
 * beyond NEAR_CLIP, so no saturated behind-camera coordinates reach here. */
static int32_t emit_floor_tile(
    const MeshStyle *style, const uint32_t *sxy, const int32_t *sz,
    int32_t v00, int32_t v10, int32_t v01, int32_t v11, int32_t shade,
    int32_t cell_col
) {
    ScreenQuad bounds;
    POLY_FT4 *poly;
    /* Exact sub-tile bounds of this flagstone cell (see above). */
    int32_t u0 = ALD_ENVIRONMENT_CELL_U(cell_col);
    int32_t v0 = ALD_ENVIRONMENT_CELL_V(ALD_ENVIRONMENT_ROW_FLOOR);
    int32_t u1 = u0 + ALD_ENVIRONMENT_CELL_W - 1;
    int32_t v1 = v0 + ALD_ENVIRONMENT_CELL_H - 1;
    int32_t x00 = (int16_t)(sxy[v00] & 0xFFFF);
    int32_t y00 = (int16_t)(sxy[v00] >> 16);
    int32_t x10 = (int16_t)(sxy[v10] & 0xFFFF);
    int32_t y10 = (int16_t)(sxy[v10] >> 16);
    int32_t x01 = (int16_t)(sxy[v01] & 0xFFFF);
    int32_t y01 = (int16_t)(sxy[v01] >> 16);
    int32_t x11 = (int16_t)(sxy[v11] & 0xFFFF);
    int32_t y11 = (int16_t)(sxy[v11] >> 16);
    int32_t visible;
    uint8_t r;
    uint8_t g;
    uint8_t b;

    gte_ldsxy3(sxy[v00], sxy[v01], sxy[v11]);
    gte_nclip();
    gte_stopz(&visible);
    if (visible <= 0) {
        return 1;
    }

    /* Screen-rejection bounds only; corner order does not matter here. */
    bounds.x[0] = x00; bounds.x[1] = x10; bounds.x[2] = x01; bounds.x[3] = x11;
    bounds.y[0] = y00; bounds.y[1] = y10; bounds.y[2] = y01; bounds.y[3] = y11;
    bounds.depth = (sz[v00] + sz[v10] + sz[v01] + sz[v11]) >> 2;
    bounds.shade = shade;
    if (outside_screen_quad(&bounds)) {
        return 1;
    }

    fog_shade(
        bounds.depth, shade, style->emissive,
        style->r, style->g, style->b, &r, &g, &b
    );

    poly = (POLY_FT4 *)allocate_primitive(
        &renderer, depth_to_ot(bounds.depth + style->bias), sizeof(POLY_FT4)
    );
    if (poly == NULL) {
        return 0;
    }
    setPolyFT4(poly);
    setRGB0(poly, r, g, b);
    /* PS1 strip order: TL, TR, BL, BR -- same order as setXY4 above. */
    setXY4(poly, x00, y00, x10, y10, x01, y01, x11, y11);
    setUV4(poly, u0, v0, u1, v0, u0, v1, u1, v1);
    poly->tpage = env_tpage;
    poly->clut = env_clut;
    ++mesh_emitted;
    return 1;
}

static void draw_floor_grid(const RenderView *view) {
    MATRIX mv;
    int32_t i;
    int32_t j;

    make_view_matrix(view, &mv);
    gte_SetRotMatrix(&mv);
    gte_SetTransMatrix(&mv);
    project_batch(floor_grid_verts, FLOOR_VERT_COUNT, 0, floor_sxy, floor_sz);

    for (j = 0; j < TILE_COUNT; ++j) {
        for (i = 0; i < TILE_COUNT; ++i) {
            int32_t v00 = j * FLOOR_GRID_N + i;
            int32_t v10 = v00 + 1;
            int32_t v01 = v00 + FLOOR_GRID_N;
            int32_t v11 = v01 + 1;
            int32_t tile = j * TILE_COUNT + i;

            /* Skip cleanly if any corner is behind/at the near plane: its
             * projected coordinates are saturated garbage and must never
             * reach setXY4.  Those tiles sit below/behind the camera,
             * off-screen. */
            if (floor_sz[v00] < NEAR_CLIP || floor_sz[v10] < NEAR_CLIP ||
                floor_sz[v01] < NEAR_CLIP || floor_sz[v11] < NEAR_CLIP) {
                continue;
            }
            if (!emit_floor_tile(
                &floor_tile_styles[tile], floor_sxy, floor_sz,
                v00, v10, v01, v11, floor_tile_shades[tile],
                floor_tile_cell[tile]
            )) {
                return;
            }
        }
    }
}

/* Dark circular blob shadow on the courtyard floor (y = -2 is just above the
 * floor, which sits at y = -1 and below). */
static void draw_shadow(const RenderView *view, const AldVec3 *center, int32_t radius) {
    static const int32_t ring_x[8] = { 4096, 2896, 0, -2896, -4096, -2896, 0, 2896 };
    static const int32_t ring_z[8] = { 0, -2896, -4096, -2896, 0, 2896, 4096, 2896 };
    SVECTOR vertices[9];
    AldFace faces[8];
    AldVec3 position;
    MeshStyle style = make_style(MAT_NONE, 12, 12, 16, 0, BIAS_SHADOW);
    int32_t k;

    vertices[0].vx = 0;
    vertices[0].vy = -2;
    vertices[0].vz = 0;
    vertices[0].pad = 0;
    for (k = 0; k < 8; ++k) {
        vertices[k + 1].vx = (int16_t)((ring_x[k] * radius) >> 12);
        vertices[k + 1].vy = -2;
        vertices[k + 1].vz = (int16_t)((ring_z[k] * radius) >> 12);
        vertices[k + 1].pad = 0;

        faces[k].v0 = 0;
        faces[k].v1 = (int16_t)(k + 1);
        faces[k].v2 = (int16_t)(((k + 1) & 7) + 1);
        faces[k].v3 = 0;
        faces[k].sides = 3;
        faces[k].shade = 255;
    }
    position.x = center->x;
    position.y = 0;
    position.z = center->z;
    draw_mesh(view, vertices, 9, faces, 8, NULL, &position, &style);
}

/* ------------------------------------------------------------------------ */
/* Courtyard: pre-baked static geometry + Far Lantern                       */
/* ------------------------------------------------------------------------ */

/* All static stonework (perimeter battlements + merlons, corner/broken/arch
 * pillars, ruined arch voussoirs, fallen blocks, lantern ironwork) is baked
 * ONCE in render_init() into world-space vertex/face buffers.  Per frame the
 * CPU therefore does no mat_from_euler, no per-box matrix compose, no vertex
 * construction and no draw_mesh call for static geometry: one view matrix is
 * loaded, chunk vertices are projected in gte_rtpt batches, whole chunks
 * behind/far/side of the camera are culled before transforming, and every
 * 4-sided face is emitted as a single POLY_FT4.  A chunk is a wall segment,
 * a pillar, the arch ring, etc. -- faces reference the shared global vertex
 * buffer so projection results live in static_sxy/static_sz. */
typedef struct {
    int16_t v0;
    int16_t v1;
    int16_t v2;
    int16_t v3;
    uint8_t sides;
    uint8_t shade;
    uint8_t style;          /* index into static_styles[] */
    uint8_t pad;
} StaticFace;

typedef struct {
    int16_t start_vert;
    int16_t vert_count;
    int16_t start_face;
    int16_t face_count;
    AldVec3 centre;         /* bounding-box centre, 1.19.12 */
    int32_t radius;         /* bounding radius, whole units (cull margin) */
} StaticChunk;

enum {
    SS_STONE = 0,       /* ashlar walls and pillars */
    SS_MERLON,          /* slightly paler crenellations */
    SS_RUBBLE,          /* fallen blocks + lantern plinth */
    SS_ARCH_L,          /* surviving arch voussoirs */
    SS_ARCH_R,          /* broken arch stubs */
    SS_IRON_POST,       /* lantern post */
    SS_IRON_ROOF,       /* lantern roof */
    SS_IRON_FINIAL,     /* lantern finial */
    SS_COUNT
};

static SVECTOR static_verts[STATIC_MAX_VERTS];
static StaticFace static_faces[STATIC_MAX_FACES];
static StaticChunk static_chunks[STATIC_MAX_CHUNKS];
static MeshStyle static_styles[STATIC_MAX_STYLES];
static uint32_t static_sxy[STATIC_MAX_VERTS];
static int32_t static_sz[STATIC_MAX_VERTS];
static int32_t static_vert_count;
static int32_t static_face_count;
static int32_t static_chunk_count;

/* Init-only builder state for the chunk currently being baked. */
static int32_t builder_chunk_start_vert;
static int32_t builder_chunk_start_face;
static int32_t builder_min[3];
static int32_t builder_max[3];

static void static_chunk_begin(void) {
    int32_t i;
    builder_chunk_start_vert = static_vert_count;
    builder_chunk_start_face = static_face_count;
    for (i = 0; i < 3; ++i) {
        builder_min[i] = 32000;
        builder_max[i] = -32000;
    }
}

static void static_chunk_end(void) {
    StaticChunk *chunk;
    int32_t vert_count = static_vert_count - builder_chunk_start_vert;
    int32_t centre[3];
    int32_t radius = 0;
    int32_t i;

    if (vert_count <= 0 || static_chunk_count >= STATIC_MAX_CHUNKS) {
        return;
    }
    chunk = &static_chunks[static_chunk_count++];
    chunk->start_vert = (int16_t)builder_chunk_start_vert;
    chunk->vert_count = (int16_t)vert_count;
    chunk->start_face = (int16_t)builder_chunk_start_face;
    chunk->face_count = (int16_t)(static_face_count - builder_chunk_start_face);
    for (i = 0; i < 3; ++i) {
        centre[i] = (builder_min[i] + builder_max[i]) / 2;
    }
    chunk->centre.x = ALD_FX(centre[0]);
    chunk->centre.y = ALD_FX(centre[1]);
    chunk->centre.z = ALD_FX(centre[2]);
    for (i = 0; i < vert_count; ++i) {
        const SVECTOR *vertex = &static_verts[builder_chunk_start_vert + i];
        int32_t dx = vertex->vx - centre[0];
        int32_t dy = vertex->vy - centre[1];
        int32_t dz = vertex->vz - centre[2];
        int32_t distance = (int32_t)ald_isqrt(
            (uint32_t)(dx * dx + dy * dy + dz * dz)
        );
        if (distance > radius) {
            radius = distance;
        }
    }
    chunk->radius = radius + 8;
}

/* Bakes one tapered prism (same 8-vertex layout/winding as draw_prism_at)
 * into world space: local corners are rotated by the Euler angles (init
 * only, never per frame) and translated to the box centre. */
static void static_add_prism(
    int32_t cx, int32_t cy, int32_t cz,
    int32_t yaw, int32_t pitch, int32_t roll,
    int32_t tx, int32_t tz, int32_t bx, int32_t bz, int32_t hy,
    int32_t style_index
) {
    SVECTOR local[8];
    int32_t start;
    int32_t i;
    int32_t f;

    if (static_vert_count + 8 > STATIC_MAX_VERTS ||
        static_face_count + 6 > STATIC_MAX_FACES) {
        return;
    }
    local[0].vx = -tx; local[0].vy = -hy; local[0].vz = -tz;
    local[1].vx =  tx; local[1].vy = -hy; local[1].vz = -tz;
    local[2].vx =  bx; local[2].vy =  hy; local[2].vz = -bz;
    local[3].vx = -bx; local[3].vy =  hy; local[3].vz = -bz;
    local[4].vx = -tx; local[4].vy = -hy; local[4].vz =  tz;
    local[5].vx =  tx; local[5].vy = -hy; local[5].vz =  tz;
    local[6].vx =  bx; local[6].vy =  hy; local[6].vz =  bz;
    local[7].vx = -bx; local[7].vy =  hy; local[7].vz =  bz;
    for (i = 0; i < 8; ++i) {
        local[i].pad = 0;
    }

    start = static_vert_count;
    if (yaw != 0 || pitch != 0 || roll != 0) {
        Mat3 rotation;
        mat_from_euler(&rotation, yaw, pitch, roll);
        for (i = 0; i < 8; ++i) {
            int32_t in[3];
            int32_t out[3];
            in[0] = local[i].vx;
            in[1] = local[i].vy;
            in[2] = local[i].vz;
            mat_vec(&rotation, in, out);
            static_verts[start + i].vx = (int16_t)(cx + out[0]);
            static_verts[start + i].vy = (int16_t)(cy + out[1]);
            static_verts[start + i].vz = (int16_t)(cz + out[2]);
            static_verts[start + i].pad = 0;
        }
    } else {
        for (i = 0; i < 8; ++i) {
            static_verts[start + i].vx = (int16_t)(cx + local[i].vx);
            static_verts[start + i].vy = (int16_t)(cy + local[i].vy);
            static_verts[start + i].vz = (int16_t)(cz + local[i].vz);
            static_verts[start + i].pad = 0;
        }
    }
    for (i = 0; i < 8; ++i) {
        const SVECTOR *vertex = &static_verts[start + i];
        int32_t coords[3];
        int32_t a;
        coords[0] = vertex->vx;
        coords[1] = vertex->vy;
        coords[2] = vertex->vz;
        for (a = 0; a < 3; ++a) {
            if (coords[a] < builder_min[a]) {
                builder_min[a] = coords[a];
            }
            if (coords[a] > builder_max[a]) {
                builder_max[a] = coords[a];
            }
        }
    }
    static_vert_count += 8;

    for (f = 0; f < 6; ++f) {
        StaticFace *face = &static_faces[static_face_count++];
        face->v0 = (int16_t)(start + box_faces[f].v0);
        face->v1 = (int16_t)(start + box_faces[f].v1);
        face->v2 = (int16_t)(start + box_faces[f].v2);
        face->v3 = (int16_t)(start + box_faces[f].v3);
        face->sides = box_faces[f].sides;
        face->shade = box_faces[f].shade;
        face->style = (uint8_t)style_index;
        face->pad = 0;
    }
}

static void static_add_box(
    int32_t cx, int32_t cy, int32_t cz,
    int32_t yaw, int32_t pitch, int32_t roll,
    int32_t hx, int32_t hy, int32_t hz, int32_t style_index
) {
    static_add_prism(
        cx, cy, cz, yaw, pitch, roll, hx, hz, hx, hz, hy, style_index
    );
}

/* A shaft that thickens toward the ground, optionally with a flared capital
 * (geometry only; chunk begin/end is the caller's job). */
static void static_add_pillar_geometry(
    int32_t x, int32_t z, int32_t half, int32_t hy,
    int32_t capital, int32_t style_index
) {
    static_add_prism(
        x, -hy, z, 0, 0, 0, half - 3, half - 3, half, half, hy, style_index
    );
    if (capital) {
        static_add_prism(
            x, -2 * hy - 4, z, 0, 0, 0,
            half + 6, half + 6, half - 1, half - 1, 5, style_index
        );
    }
}

static void static_add_pillar(
    int32_t x, int32_t z, int32_t half, int32_t hy,
    int32_t capital, int32_t style_index
) {
    static_chunk_begin();
    static_add_pillar_geometry(x, z, half, hy, capital, style_index);
    static_chunk_end();
}

/* One 108-unit battlement segment: wall box plus two tapered merlons. */
static void static_add_wall_segment(int32_t cx, int32_t cz, int32_t along_x) {
    int32_t k;
    static_chunk_begin();
    static_add_box(
        cx, -60, cz, 0, 0, 0,
        along_x ? TILE_HALF : 20, 60, along_x ? 20 : TILE_HALF, SS_STONE
    );
    for (k = -1; k <= 1; k += 2) {
        int32_t mx = cx + (along_x ? k * 27 : 0);
        int32_t mz = cz + (along_x ? 0 : k * 27);
        if (along_x) {
            static_add_prism(mx, -132, mz, 0, 0, 0, 11, 16, 14, 20, 12, SS_MERLON);
        } else {
            static_add_prism(mx, -132, mz, 0, 0, 0, 16, 11, 20, 14, 12, SS_MERLON);
        }
    }
    static_chunk_end();
}

/* Bakes the whole static courtyard once.  Coordinates and tints mirror the
 * old per-frame draw_courtyard() exactly. */
static void build_static_courtyard(void) {
    static const int16_t left_dx[5] = { -59, -53, -42, -27, -9 };
    static const int16_t left_dy[5] = { -9, -27, -42, -53, -59 };
    static const int16_t left_roll[5] = { -922, -717, -512, -307, -102 };
    static const int16_t right_dx[2] = { 59, 53 };
    static const int16_t right_dy[2] = { -9, -27 };
    static const int16_t right_roll[2] = { 922, 717 };
    int32_t i;
    int32_t k;

    static_styles[SS_STONE] = make_style(MAT_ENV_STONE, 118, 112, 116, 0, BIAS_NONE);
    static_styles[SS_MERLON] = make_style(MAT_ENV_STONE, 124, 118, 122, 0, BIAS_NONE);
    static_styles[SS_RUBBLE] = make_style(MAT_ENV_STONE, 110, 104, 108, 0, BIAS_NONE);
    static_styles[SS_ARCH_L] = make_style(MAT_ENV_ARCH, 122, 114, 118, 0, BIAS_NONE);
    static_styles[SS_ARCH_R] = make_style(MAT_ENV_ARCH, 116, 110, 114, 0, BIAS_NONE);
    static_styles[SS_IRON_POST] = make_style(MAT_IRON, 100, 96, 96, 0, BIAS_NONE);
    static_styles[SS_IRON_ROOF] = make_style(MAT_IRON, 104, 100, 104, 0, BIAS_NONE);
    static_styles[SS_IRON_FINIAL] = make_style(MAT_IRON, 110, 104, 104, 0, BIAS_NONE);
    static_vert_count = 0;
    static_face_count = 0;
    static_chunk_count = 0;

    /* Perimeter battlements, built from 108-unit segments. */
    for (i = 0; i < TILE_COUNT; ++i) {
        int32_t c = -ARENA_EDGE + TILE_HALF + i * TILE_SIZE;
        static_add_wall_segment(c, -ARENA_EDGE, 1);
        static_add_wall_segment(c, ARENA_EDGE, 1);
        static_add_wall_segment(-ARENA_EDGE, c, 0);
        static_add_wall_segment(ARENA_EDGE, c, 0);
    }

    /* Corner pillars with flared capitals. */
    static_add_pillar(-ARENA_EDGE, -ARENA_EDGE, 26, 70, 1, SS_STONE);
    static_add_pillar( ARENA_EDGE, -ARENA_EDGE, 26, 70, 1, SS_STONE);
    static_add_pillar(-ARENA_EDGE,  ARENA_EDGE, 26, 70, 1, SS_STONE);
    static_add_pillar( ARENA_EDGE,  ARENA_EDGE, 26, 70, 1, SS_STONE);

    /* Broken pillars with fallen rubble (these block movement). */
    static_chunk_begin();
    static_add_pillar_geometry(
        ALD_BROKEN_PILLAR_A_X, ALD_BROKEN_PILLAR_A_Z, 20, 45, 0, SS_STONE
    );
    static_add_box(-215, -12, -390, 300, 0, 0, 18, 12, 14, SS_RUBBLE);
    static_chunk_end();

    static_chunk_begin();
    static_add_pillar_geometry(
        ALD_BROKEN_PILLAR_B_X, ALD_BROKEN_PILLAR_B_Z, 20, 30, 0, SS_STONE
    );
    static_add_box(330, -10, 372, 150, 0, 0, 16, 10, 14, SS_RUBBLE);
    static_chunk_end();

    /* Ruined archway behind the Far Lantern: two pillars, the surviving half
     * of the arch (seven voussoir blocks rolled along the curve) and a fallen
     * block. */
    static_add_pillar(ALD_ARCH_LEFT_X, ALD_ARCH_Z, 18, 80, 0, SS_STONE);
    static_add_pillar(ALD_ARCH_RIGHT_X, ALD_ARCH_Z, 18, 80, 0, SS_STONE);
    static_chunk_begin();
    {
        int32_t cx = (ALD_ARCH_LEFT_X + ALD_ARCH_RIGHT_X) / 2;
        int32_t cy = -160;
        for (k = 0; k < 5; ++k) {
            static_add_box(
                cx + left_dx[k], cy + left_dy[k], ALD_ARCH_Z,
                0, 0, left_roll[k], 11, 8, 18, SS_ARCH_L
            );
        }
        for (k = 0; k < 2; ++k) {
            static_add_box(
                cx + right_dx[k], cy + right_dy[k], ALD_ARCH_Z,
                0, 0, right_roll[k], 11, 8, 18, SS_ARCH_R
            );
        }
    }
    static_chunk_end();
    static_chunk_begin();
    static_add_box(262, -14, 462, 200, 0, 0, 26, 14, 18, SS_RUBBLE);
    static_chunk_end();

    /* Far Lantern stone/ironwork: plinth, flared post, peaked roof, finial.
     * The glowing lamp glass and halo stay dynamic in draw_lantern(). */
    static_chunk_begin();
    static_add_box(
        ALD_LANTERN_X, -6, ALD_LANTERN_Z, 0, 0, 0, 14, 6, 14, SS_RUBBLE
    );
    static_add_prism(
        ALD_LANTERN_X, -80, ALD_LANTERN_Z, 0, 0, 0, 6, 6, 9, 9, 74, SS_IRON_POST
    );
    static_add_prism(
        ALD_LANTERN_X, -208, ALD_LANTERN_Z, 0, 0, 0, 3, 3, 31, 31, 12, SS_IRON_ROOF
    );
    static_add_box(
        ALD_LANTERN_X, -224, ALD_LANTERN_Z, 0, 0, 0, 3, 4, 3, SS_IRON_FINIAL
    );
    static_chunk_end();
}

/* Per frame: cull each chunk by its baked centre+radius, project its shared
 * vertices in one gte_rtpt batch under the single view matrix, and emit its
 * faces as POLY_FT4 quads (one nclip each).  The view matrix is reloaded per
 * chunk because the rare clipped-face fallback leaves an identity matrix in
 * the GTE; that is still one load per chunk instead of one per box. */
static void draw_static_courtyard(const RenderView *view) {
    MATRIX mv;
    int32_t chunk_index;

    make_view_matrix(view, &mv);

    for (chunk_index = 0; chunk_index < static_chunk_count; ++chunk_index) {
        const StaticChunk *chunk = &static_chunks[chunk_index];
        int32_t centre[3];
        int32_t face_index;

        view_offset(view, &chunk->centre, centre);
        if (centre[2] < -CULL_BEHIND - chunk->radius ||
            centre[2] > FOG_FAR + chunk->radius ||
            ald_abs(centre[0]) > centre[2] + CULL_SIDE + chunk->radius) {
            continue;
        }

        gte_SetRotMatrix(&mv);
        gte_SetTransMatrix(&mv);
        project_batch(
            &static_verts[chunk->start_vert], chunk->vert_count,
            chunk->start_vert, static_sxy, static_sz
        );

        for (face_index = 0; face_index < chunk->face_count; ++face_index) {
            const StaticFace *face =
                &static_faces[chunk->start_face + face_index];
            const MeshStyle *style = &static_styles[face->style];
            const AldMaterial *mat = &materials[style->material];
            int32_t indices[4];
            int32_t count = face->sides == 3 ? 3 : 4;
            int32_t in_front = 0;
            int32_t j;
            int32_t ok = 1;

            indices[0] = face->v0;
            indices[1] = face->v1;
            indices[2] = face->v2;
            indices[3] = face->v3;
            for (j = 0; j < count; ++j) {
                if (static_sz[indices[j]] >= NEAR_CLIP) {
                    ++in_front;
                }
            }
            if (in_front == count) {
                if (count == 4) {
                    ok = emit_projected_quad(
                        style, 0, mat, static_sxy, static_sz,
                        indices[0], indices[1], indices[2], indices[3],
                        face->shade
                    );
                } else {
                    ok = emit_projected_triangle(
                        style, 0, mat, static_sxy, static_sz, indices,
                        0, 1, 2, face->shade
                    );
                }
            } else if (in_front > 0) {
                ok = emit_clipped_face(
                    style, 0, mat, &mv, static_verts, indices, count,
                    face->shade
                );
            } else {
                continue;
            }
            if (!ok) {
                return;
            }
        }
    }
}

/* A texel rectangle of one atlas cell, as POLY_FT4 UV coordinates. */
typedef struct {
    uint8_t u0;
    uint8_t v0;
    uint8_t u1;
    uint8_t v1;
    uint16_t tpage;
    uint16_t clut;
} SpriteCell;

static void sprite_cell_set(
    SpriteCell *cell, uint16_t tpage, uint16_t clut,
    int32_t u, int32_t v, int32_t w, int32_t h
) {
    cell->u0 = (uint8_t)u;
    cell->v0 = (uint8_t)v;
    cell->u1 = (uint8_t)(u + w - 1);
    cell->v1 = (uint8_t)(v + h - 1);
    cell->tpage = tpage;
    cell->clut = clut;
}

/* Corner order of every billboard: 0 TL, 1 TR, 2 BL, 3 BR -- exactly the
 * strip (Z) order setXY4/setUV4 want.  side is -1/+1 across the quad, up is
 * 0 (feet, on `base`) or 1 (head). */
static const int8_t billboard_side[4] = { -1, 1, -1, 1 };
static const int8_t billboard_up[4] = { 1, 1, 0, 0 };

/* A camera-facing cylindrical billboard textured from an atlas cell.  base is
 * the bottom centre in fixed-point world space; the quad rises `height` units
 * from it and spans `half_w` units either side along the camera's right axis.
 * Emitted as ONE POLY_FT4 in PS1 strip order (TL, TR, BL, BR).
 *
 * spin is a 1.12 rotation (4096 = a full turn) applied to the four corners in
 * the billboard's own plane, about the pivot (pivot_side, pivot_up) given in
 * world units from the bottom centre.  spin == 0 leaves the quad upright and
 * costs nothing extra: no sine/cosine, no per-corner rotation.  The dodge roll
 * uses it to somersault the crouch frame about the character's own centre,
 * which is why the pivot comes from the frame's artwork box rather than from
 * the empty headroom of the tall 64x128 cell. */
static int32_t draw_billboard_spin(
    const RenderView *view, const AldVec3 *base, int32_t half_w, int32_t height,
    const SpriteCell *cell, int32_t flip_u, int32_t r, int32_t g, int32_t b,
    int32_t bias, int32_t spin, int32_t pivot_side, int32_t pivot_up
) {
    int32_t cam_pos[3];
    int32_t corner_x[4];
    int32_t corner_y[4];
    int32_t sine = 0;
    int32_t cosine = ALD_ONE;
    MATRIX mv;
    SVECTOR verts[4];
    uint32_t sxy[4];
    int32_t sz[4];
    int32_t depth;
    uint8_t fr;
    uint8_t fg;
    uint8_t fb;
    uint8_t u0;
    uint8_t u1;
    uint8_t v0;
    uint8_t v1;
    POLY_FT4 *poly;
    int32_t i;
    int32_t j;

    if (spin != 0) {
        spin = ald_angle_wrap(spin);
        sine = isin(spin);
        cosine = icos(spin);
    }
    for (i = 0; i < 4; ++i) {
        int32_t side = (int32_t)billboard_side[i] * half_w;
        int32_t up = billboard_up[i] ? height : 0;
        if (spin != 0) {
            /* Rotate about the pivot inside the billboard plane. */
            int32_t local_x = side - pivot_side;
            int32_t local_y = up - pivot_up;
            side = pivot_side +
                (((cosine * local_x) >> 12) - ((sine * local_y) >> 12));
            up = pivot_up +
                (((sine * local_x) >> 12) + ((cosine * local_y) >> 12));
        }
        corner_x[i] = side;
        corner_y[i] = up;
    }

    view_offset(view, base, cam_pos);
    for (i = 0; i < 3; ++i) {
        for (j = 0; j < 3; ++j) {
            mv.m[i][j] = (int16_t)view->axis.m[i][j];
        }
        mv.t[i] = cam_pos[i];
    }
    gte_SetRotMatrix(&mv);
    gte_SetTransMatrix(&mv);

    /* Local x follows the camera's right axis, local y is world up. */
    for (i = 0; i < 4; ++i) {
        verts[i].vx = (int16_t)((view->axis.m[0][0] * corner_x[i]) >> 12);
        verts[i].vy = (int16_t)(-corner_y[i]);
        verts[i].vz = (int16_t)((view->axis.m[0][2] * corner_x[i]) >> 12);
        verts[i].pad = 0;
    }

    gte_ldv3(&verts[0], &verts[1], &verts[2]);
    gte_rtpt();
    gte_stsxy3(&sxy[0], &sxy[1], &sxy[2]);
    gte_stsz3(&sz[0], &sz[1], &sz[2]);

    gte_ldv0(&verts[3]);
    gte_rtps();
    gte_stsxy(&sxy[3]);
    gte_stsz(&sz[3]);

    if (sz[0] < NEAR_CLIP || sz[1] < NEAR_CLIP ||
        sz[2] < NEAR_CLIP || sz[3] < NEAR_CLIP) {
        return 0;
    }
    depth = (sz[0] + sz[1] + sz[2] + sz[3]) >> 2;
    fog_shade(depth, 255, 0, r, g, b, &fr, &fg, &fb);

    poly = (POLY_FT4 *)allocate_primitive(
        &renderer, depth_to_ot(depth + bias), sizeof(POLY_FT4)
    );
    if (poly == NULL) {
        return 0;
    }
    setPolyFT4(poly);
    setRGB0(poly, fr, fg, fb);
    setXY4(
        poly,
        (int16_t)(sxy[0] & 0xFFFF), (int16_t)(sxy[0] >> 16),
        (int16_t)(sxy[1] & 0xFFFF), (int16_t)(sxy[1] >> 16),
        (int16_t)(sxy[2] & 0xFFFF), (int16_t)(sxy[2] >> 16),
        (int16_t)(sxy[3] & 0xFFFF), (int16_t)(sxy[3] >> 16)
    );
    u0 = cell->u0;
    u1 = cell->u1;
    v0 = cell->v0;
    v1 = cell->v1;
    if (flip_u) {
        uint8_t tmp = u0;
        u0 = u1;
        u1 = tmp;
    }
    setUV4(poly, u0, v0, u1, v0, u0, v1, u1, v1);
    poly->tpage = cell->tpage;
    poly->clut = cell->clut;
    ++mesh_emitted;
    return 1;
}

/* Upright billboard (the common case): no spin, no pivot arithmetic. */
static int32_t draw_billboard(
    const RenderView *view, const AldVec3 *base, int32_t half_w, int32_t height,
    const SpriteCell *cell, int32_t flip_u, int32_t r, int32_t g, int32_t b,
    int32_t bias
) {
    return draw_billboard_spin(
        view, base, half_w, height, cell, flip_u, r, g, b, bias, 0, 0, 0
    );
}

/* The Far Lantern flame: an animated fx_atlas billboard above the lamp glass.
 * It replaces the additive halo motes; the lamp prism itself is unchanged. */
static void draw_lantern(const RenderView *view, int32_t flicker, int32_t flame_frame) {
    AldVec3 base;
    SpriteCell cell;

    /* Plinth, post, roof and finial are baked into the static mesh; only the
     * glowing lamp glass (flickering) and its flame are per-frame. */
    draw_prism(
        view, ALD_LANTERN_X, -170, ALD_LANTERN_Z, 0, 0, 0, 21, 21, 17, 17, 28,
        make_style(MAT_NONE, 255, flicker, 65, 1, BIAS_NONE)
    );

    base.x = ALD_FX(ALD_LANTERN_X);
    base.y = ALD_FX(-166);
    base.z = ALD_FX(ALD_LANTERN_Z);
    sprite_cell_set(
        &cell, fx_tpage, fx_clut,
        ALD_FX_CELL_U(ALD_FX_COL_FLAME0 + flame_frame), ALD_FX_CELL_V(ALD_FX_ROW_FLAME),
        ALD_FX_CELL_W, ALD_FX_CELL_H
    );
    draw_billboard(view, &base, 24, 56, &cell, 0, 136, 128, 120, BIAS_EFFECT);
}

static void draw_courtyard(const RenderView *view, const AldGame *game) {
    int32_t flicker = 190 + (int32_t)((game->frame >> 3) & 31);
    int32_t flame_frame = (int32_t)((game->frame >> 2) & 3);

    /* Batched shared-vertex floor grid (100 POLY_FT4 environment flagstones),
     * then the pre-baked static stonework chunks, then the dynamic lantern. */
    draw_floor_grid(view);
    draw_static_courtyard(view);
    draw_lantern(view, flicker, flame_frame);
}

/* ------------------------------------------------------------------------ */
/* Actors                                                                   */
/* ------------------------------------------------------------------------ */

/* Yaw of the sword arm over the swing: wind back to the right, cut across to
 * the left, then recover.  phase = frames since the attack began. */
static int32_t attack_yaw(int32_t phase) {
    if (phase < SWING_WINDUP_END) {
        return phase * (SWING_YAW_START / SWING_WINDUP_END);
    }
    if (phase < SWING_STRIKE_END) {
        return SWING_YAW_START -
            (phase - SWING_WINDUP_END) *
            ((SWING_YAW_START - SWING_YAW_END) / (SWING_STRIKE_END - SWING_WINDUP_END));
    }
    return SWING_YAW_END +
        (phase - SWING_STRIKE_END) *
        (-SWING_YAW_END / (ALD_ATTACK_DURATION - SWING_STRIKE_END));
}

/* Glowing, translucent crescent following the blade.  Drawn additively as
 * POLY_F3 triangles in both windings (so it shows from any side), brightest at
 * the leading edge, and faded out after the strike. */
static void draw_slash_arc(
    const RenderView *view, const AldPlayer *player, int32_t phase
) {
    static const int32_t level[3] = { 70, 135, 215 };
    static const AldFace faces[4] = {
        { 0, 1, 2, 0, 3, 255 },
        { 0, 2, 3, 0, 3, 255 },
        { 0, 2, 1, 0, 3, 255 },
        { 0, 3, 2, 0, 3, 255 }
    };
    Mat3 facing_m;
    int32_t current;
    int32_t fade;
    int32_t q;

    if (phase < SWING_WINDUP_END || phase > SWING_ARC_FADE_END) {
        return;
    }
    current = attack_yaw(phase < SWING_STRIKE_END ? phase : SWING_STRIKE_END);
    if (current >= SWING_YAW_START - 24) {
        return;
    }
    fade = phase <= SWING_STRIKE_END ?
        256 : (SWING_ARC_FADE_END - phase) * (256 / (SWING_ARC_FADE_END - SWING_STRIKE_END));
    mat_rot_y(&facing_m, player->facing);

    for (q = 0; q < 3; ++q) {
        SVECTOR vertices[4];
        MeshStyle style;
        int32_t span = current - SWING_YAW_START;
        int32_t a0 = SWING_YAW_START + (span * q) / 3;
        int32_t a1 = SWING_YAW_START + (span * (q + 1)) / 3;
        int32_t r = (level[q] * fade) >> 8;

        /* Annulus sector around the shoulder (38, -104, 0), at blade height. */
        vertices[0].vx = (int16_t)(38 + ((38 * isin(a0)) >> 12));
        vertices[0].vz = (int16_t)((38 * icos(a0)) >> 12);
        vertices[1].vx = (int16_t)(38 + ((104 * isin(a0)) >> 12));
        vertices[1].vz = (int16_t)((104 * icos(a0)) >> 12);
        vertices[2].vx = (int16_t)(38 + ((104 * isin(a1)) >> 12));
        vertices[2].vz = (int16_t)((104 * icos(a1)) >> 12);
        vertices[3].vx = (int16_t)(38 + ((38 * isin(a1)) >> 12));
        vertices[3].vz = (int16_t)((38 * icos(a1)) >> 12);
        vertices[0].vy = vertices[1].vy = vertices[2].vy = vertices[3].vy = -84;
        vertices[0].pad = vertices[1].pad = vertices[2].pad = vertices[3].pad = 0;

        style = make_style(
            MAT_NONE, r, (r * 235) >> 8, (r * 165) >> 8, 1, BIAS_EFFECT
        );
        style.translucent = 1;
        style.single_slot = 1;
        draw_mesh(view, vertices, 4, faces, 4, &facing_m, &player->position, &style);
    }
}

/* Billboard sizes are derived from the packed artwork box, not from the cell,
 * so doubling the frame to 64x128 / 80x128 does not change how big a character
 * looks on screen -- only how many texels describe it.
 *
 * Hero: the 62x58-texel content box at 1.5 world units per texel (the ratio
 * the 64x64 cell / 96x96 quad already used) is 93 x 87 units.
 * Hollow Sentinel: the 77x82-texel content box keeps the existing 2.5D
 * cylinder proportions (72 x 136 for a 64x64 cell), i.e. 68 x 132 units. */
#define HERO_HALF_W 46              /* 93 / 2 */
#define HERO_HEIGHT 87

#define ENEMY_HALF_W 34             /* 68 / 2 */
#define ENEMY_HEIGHT 132
#define ENEMY_DEATH_FRAMES 60       /* crumble + heap, then the body is gone */
#define ENEMY_OVERHEAD_FRAMES 12    /* last windup frames, raised overhead */
#define ENEMY_SLAM_FRAMES 6         /* first recovery frames, the ground slam */
#define ENEMY_MARCH_DISTANCE ALD_FX(110)

static void draw_player(const RenderView *view, const AldGame *game) {
    const AldPlayer *player = &game->player;
    int32_t rel_angle = ald_angle_wrap(player->facing - game->camera_yaw);
    int32_t dir;
    int32_t flip_u = 0;
    int32_t row;
    int32_t col = ALD_HERO_COL_IDLE;
    int32_t frame;
    int32_t phase = -1;
    int32_t spin = 0;
    int32_t pivot_side = 0;
    int32_t pivot_up = 0;
    SpriteCell cell;
    /* Walk cycle: idle is not in the loop; walk 1-2-3-2 (ping-pong).  The
     * pose only advances once per ALD_STRIDE_STEP of ground covered, so the
     * legs stay locked to the (unchanged) movement speed. */
    static const int32_t walk_cycle[4] = { 1, 2, 3, 2 };

    if (rel_angle < 512 || rel_angle >= 3584) {
        dir = ALD_HERO_DIR_NORTH;
    } else if (rel_angle < 1536) {
        dir = ALD_HERO_DIR_EAST;
    } else if (rel_angle < 2560) {
        dir = ALD_HERO_DIR_SOUTH;
    } else {
        dir = ALD_HERO_DIR_EAST;
        flip_u = 1;
    }

    row = dir;
    if (player->state == ALD_ACTOR_ROLL) {
        /* Dodge roll: the crouch frame somersaults in place.  The spin runs
         * from 0 to a full turn (4096) across ALD_ROLL_DURATION frames and is
         * applied to the billboard's four corners about the frame's own pivot,
         * so the body tumbles cleanly instead of pivoting around the empty
         * headroom of the taller cell. */
        row = ALD_HERO_ROW_COMBAT;
        col = ALD_HERO_COL_ROLL_HURT;
        spin = ald_clamp(
            ALD_ROLL_DURATION - player->state_time, 0, ALD_ROLL_DURATION
        ) * ALD_ROLL_SPIN_PER_FRAME;
        /* Tumble the way the dodge actually travels across the screen: a
         * positive spin is counter-clockwise, so rolling toward the camera's
         * right must turn clockwise. */
        if (((player->roll_x * view->axis.m[0][0] +
              player->roll_z * view->axis.m[0][2]) >> 12) > 0) {
            spin = -spin;
        }
    } else if (player->state == ALD_ACTOR_DEAD || player->state == ALD_ACTOR_HURT) {
        row = ALD_HERO_ROW_COMBAT;
        col = ALD_HERO_COL_ROLL_HURT;
    } else if (player->state == ALD_ACTOR_ATTACK) {
        phase = ald_clamp(ALD_ATTACK_DURATION - player->state_time, 0, ALD_ATTACK_DURATION);
        if (phase < SWING_WINDUP_END) {
            row = ALD_HERO_ROW_COMBAT;
            col = ALD_HERO_COL_WINDUP;
        } else if (phase < SWING_STRIKE_END) {
            row = ALD_HERO_ROW_COMBAT;
            col = ALD_HERO_COL_SLASH;
        }
        /* Recovery: back to the movement row's idle pose. */
    } else if (player->state == ALD_ACTOR_GUARD) {
        row = ALD_HERO_ROW_COMBAT;
        col = ALD_HERO_COL_GUARD;
    } else if (game->player_moving) {
        col = walk_cycle[(player->walk_distance / ALD_STRIDE_STEP) & 3];
    }

    /* Frame tables carry the page, the texel origin inside that page and the
     * roll pivot: the two 256x256 pages hold rows 0/1 and rows 2/3. */
    frame = ALD_HERO_FRAME(row, col);
    sprite_cell_set(
        &cell, hero_tpage[ald_hero_frame_page[frame]], hero_clut,
        (int32_t)ald_hero_frame_u[frame] + ALD_HERO_CONTENT_U,
        (int32_t)ald_hero_frame_v[frame] + ALD_HERO_CONTENT_V,
        ALD_HERO_CONTENT_W, ALD_HERO_CONTENT_H
    );
    if (spin != 0) {
        /* Pivot in 7-bit fractions of the content box (128 == 100%). */
        pivot_side = ((HERO_HALF_W * 2) *
            (int32_t)ald_hero_frame_pivot_x[frame]) >> 7;
        pivot_side -= HERO_HALF_W;
        pivot_up = (HERO_HEIGHT *
            (int32_t)ald_hero_frame_pivot_y[frame]) >> 7;
    }
    draw_billboard_spin(view, &player->position, HERO_HALF_W, HERO_HEIGHT,
        &cell, flip_u, 128, 128, 128, BIAS_NONE, spin, pivot_side, pivot_up);

    if (phase >= 0) {
        draw_slash_arc(view, player, phase);
    }
}

static void draw_enemy(const RenderView *view, const AldGame *game) {
    const AldEnemy *enemy = &game->enemy;
    int32_t rel_angle = ald_angle_wrap(enemy->facing - game->camera_yaw);
    int32_t dx = game->player.position.x - enemy->position.x;
    int32_t dz = game->player.position.z - enemy->position.z;
    int32_t adx = dx < 0 ? -dx : dx;
    int32_t adz = dz < 0 ? -dz : dz;
    int32_t approaching = (adx + adz) > ENEMY_MARCH_DISTANCE;
    int32_t flip_u = 0;
    int32_t row = ALD_ENEMY_ROW_FRONT;
    int32_t col;
    int32_t frame;
    int32_t elapsed;
    int32_t tint_r = 128;
    int32_t tint_g = 128;
    int32_t tint_b = 128;
    const int32_t *foe_tint = NULL;
    SpriteCell cell;

    /* Each gate and road encounter shares the sentinel sheet, tinted to its
     * own undead archetype (Road Warden, Drowned Reaver, Grey Wight, Wraith). */
    if (game->encounter_index >= 0) {
        const AldEncounter *encounter =
            encounter_at_index(game->encounter_index);
        if (encounter != NULL) {
            foe_tint = encounter->tint;
        }
    } else if (game->local_zone >= 0) {
        const AldPortal *portal = portal_at_index(game->local_zone);
        if (portal != NULL) {
            foe_tint = portal->enemy_tint;
        }
    }
    if (foe_tint != NULL) {
        tint_r = (tint_r * foe_tint[0]) >> 7;
        tint_g = (tint_g * foe_tint[1]) >> 7;
        tint_b = (tint_b * foe_tint[2]) >> 7;
    }

    /* Facing relative to the camera: the sheet has Front, Away and Right
     * views; the left side is the Right view mirrored (UV flip). */
    if (rel_angle < 512 || rel_angle >= 3584) {
        col = ALD_ENEMY_COL_IDLE_BACK;
    } else if (rel_angle < 1536) {
        col = ALD_ENEMY_COL_IDLE_RIGHT;
    } else if (rel_angle < 2560) {
        col = ALD_ENEMY_COL_IDLE_FRONT;
    } else {
        col = ALD_ENEMY_COL_IDLE_RIGHT;
        flip_u = 1;
    }

    if (enemy->state == ALD_ACTOR_DEAD) {
        elapsed = ALD_ENEMY_RESPAWN - enemy->state_time;
        if (elapsed >= ENEMY_DEATH_FRAMES) {
            return;
        }
        row = ALD_ENEMY_ROW_DEATH;
        if (elapsed < 12) {
            col = ALD_ENEMY_COL_CRUMBLE_A;
        } else if (elapsed < 24) {
            col = ALD_ENEMY_COL_CRUMBLE_B;
        } else {
            col = ALD_ENEMY_COL_COLLAPSE;
        }
    } else if (enemy->state == ALD_ACTOR_HURT) {
        row = ALD_ENEMY_ROW_DEATH;
        col = ALD_ENEMY_COL_HURT;
        if (enemy->state_time & 2) {
            tint_r = 200;
            tint_g = 90;
            tint_b = 80;
        }
    } else if (enemy->state == ALD_ACTOR_WINDUP) {
        row = ALD_ENEMY_ROW_ATTACK;
        col = (enemy->state_time > ENEMY_OVERHEAD_FRAMES) ?
            ALD_ENEMY_COL_WINDUP_A : ALD_ENEMY_COL_WINDUP_B;
    } else if (enemy->state == ALD_ACTOR_RECOVER) {
        row = ALD_ENEMY_ROW_ATTACK;
        elapsed = ALD_ENEMY_RECOVER - enemy->state_time;
        col = (elapsed < ENEMY_SLAM_FRAMES) ?
            ALD_ENEMY_COL_SLAM : ALD_ENEMY_COL_RECOVER;
    } else if (approaching && col == ALD_ENEMY_COL_IDLE_RIGHT) {
        /* Right-facing march alternates with the idle frame, one pose per
         * ALD_STRIDE_STEP of ground the sentinel actually covers -- the same
         * cadence rule as the hero, at the sentinel's slower march speed. */
        col = ((enemy->walk_distance / ALD_STRIDE_STEP) & 1) ?
            ALD_ENEMY_COL_MARCH_RIGHT : ALD_ENEMY_COL_IDLE_RIGHT;
    }

    frame = ALD_ENEMY_FRAME(row, col);
    sprite_cell_set(
        &cell, enemy_tpage[ald_enemy_frame_page[frame]], enemy_clut,
        (int32_t)ald_enemy_frame_u[frame] + ALD_ENEMY_CONTENT_U,
        (int32_t)ald_enemy_frame_v[frame] + ALD_ENEMY_CONTENT_V,
        ALD_ENEMY_CONTENT_W, ALD_ENEMY_CONTENT_H
    );
    draw_billboard(view, &enemy->position, ENEMY_HALF_W, ENEMY_HEIGHT, &cell,
        flip_u, tint_r, tint_g, tint_b, BIAS_NONE);

    if (enemy->state == ALD_ACTOR_WINDUP) {
        /* The telegraph: a pulsing amber glow over the raised greatsword. */
        int32_t flash = (game->frame & 8) ? 255 : 130;
        draw_box(
            view, ALD_TO_UNITS(enemy->position.x),
            ALD_TO_UNITS(enemy->position.y) - 185, ALD_TO_UNITS(enemy->position.z),
            0, 0, 0, 7, 18, 7, GLOW(flash, 40, 30)
        );
    }
}

/* A spark billboard at the point of impact, shown during hit-stop.  It is
 * pulled toward the attacker so it sits on the struck surface. */
static void draw_hit_spark(const RenderView *view, const AldGame *game) {
    const AldEnemy *enemy = &game->enemy;
    AldVec3 base = enemy->position;
    int32_t dx = game->player.position.x - enemy->position.x;
    int32_t dz = game->player.position.z - enemy->position.z;
    SpriteCell cell;

    ald_normalize_xz(&dx, &dz, ALD_FX(24));
    base.x += dx;
    base.z += dz;
    base.y -= ALD_FX(92);       /* spark centre, chest height */
    base.y += ALD_FX(20);       /* billboard bottom: 40 units tall, centred */

    sprite_cell_set(
        &cell, fx_tpage, fx_clut,
        ALD_FX_CELL_U(ALD_FX_COL_HIT_SPARK), ALD_FX_CELL_V(ALD_FX_ROW_ACTION),
        ALD_FX_CELL_W, ALD_FX_CELL_H
    );
    draw_billboard(view, &base, 20, 40, &cell, 0, 255, 240, 170, BIAS_EFFECT);
}


/* ------------------------------------------------------------------------ */
/* HUD                                                                      */
/* ------------------------------------------------------------------------ */

/* Same perspective as the GTE (gte_SetGeomScreen / geometry offset). */
static int32_t project_point(
    const RenderView *view, const AldVec3 *pos, int32_t lift,
    int32_t *screen_x, int32_t *screen_y
) {
    AldVec3 point = *pos;
    int32_t c[3];
    point.y -= ALD_FX(lift);
    view_offset(view, &point, c);
    if (c[2] < NEAR_CLIP) {
        return 0;
    }
    *screen_x = ALD_SCREEN_W / 2 + (c[0] * PROJECTION_DISTANCE) / c[2];
    *screen_y = ALD_SCREEN_H / 2 + (c[1] * PROJECTION_DISTANCE) / c[2];
    return 1;
}

/* ------------------------------------------------------------------------ */
/* Overworld terrain (Step 2.2)                                             */
/* ------------------------------------------------------------------------ */

/* Per-biome modulation tints.  The terrain textures carry the detail; these
 * only steer the hue slightly.  All styles draw with BIAS_FLOOR so actors
 * always sit on top. */
static const uint8_t ow_biome_tint[ALD_OW_BIOME_ASH_BONE + 1][3] = {
    { 238, 248, 232 },   /* GRASS */
    { 214, 232, 210 },   /* FOREST */
    { 206, 224, 248 },   /* WATER_DEEP */
    { 224, 238, 255 },   /* WATER_SHALLOW */
    { 240, 248, 255 },   /* WATER_FOAM */
    { 240, 232, 214 },   /* SHORE */
    { 240, 232, 218 },   /* ROAD */
    { 226, 218, 204 },   /* ROAD_WORN */
    { 218, 230, 202 },   /* ROAD_MOSS */
    { 210, 220, 196 },   /* ROAD_MOSS_WORN */
    { 226, 222, 216 },   /* ROCK */
    { 250, 248, 244 },   /* ROCK_SNOW */
    { 222, 218, 212 },   /* ASH */
    { 238, 234, 224 }    /* ASH_BONE */
};

/* Builds the world-unit SVECTOR heightmap from the baked tables and the
 * per-biome styles.  Called once from render_init(), after overworld_bake(). */
static void build_overworld(void) {
    const int16_t *heights = overworld_heights();
    int32_t i;
    int32_t j;

    for (j = 0; j < ALD_OW_GRID_N; ++j) {
        for (i = 0; i < ALD_OW_GRID_N; ++i) {
            SVECTOR *vertex = &ow_verts[j * ALD_OW_GRID_N + i];
            int32_t h = heights[j * ALD_OW_GRID_N + i];
            vertex->vx = (int16_t)(-ALD_OW_HALF + i * ALD_OW_SPACING);
            vertex->vy = (int16_t)(-h);
            vertex->vz = (int16_t)(-ALD_OW_HALF + j * ALD_OW_SPACING);
            vertex->pad = 0;
            ow_flat_verts[j * ALD_OW_GRID_N + i].vx = vertex->vx;
            ow_flat_verts[j * ALD_OW_GRID_N + i].vy =
                (int16_t)(-ALD_OW_WATER_LEVEL);
            ow_flat_verts[j * ALD_OW_GRID_N + i].vz = vertex->vz;
            ow_flat_verts[j * ALD_OW_GRID_N + i].pad = 0;
        }
    }
    for (i = 0; i <= ALD_OW_BIOME_ASH_BONE; ++i) {
        ow_biome_styles[i] = make_style(
            MAT_NONE, ow_biome_tint[i][0], ow_biome_tint[i][1],
            ow_biome_tint[i][2], 0, BIAS_FLOOR
        );
    }
}

/* One overworld terrain quad, textured from the terrain atlas.  Winding and
 * UV order follow the courtyard floor-grid path exactly (see emit_floor_tile):
 * corners are written to the primitive in PS1 strip Z-order (TL, TR, BL, BR)
 * straight from the grid indices, never re-swapped. */
static int32_t emit_terrain_tile(
    const MeshStyle *style, const uint32_t *sxy, const int32_t *sz,
    int32_t v00, int32_t v10, int32_t v01, int32_t v11, int32_t shade,
    int32_t cell_col, int32_t cell_row
) {
    ScreenQuad bounds;
    POLY_FT4 *poly;
    int32_t u0 = ALD_OVERWORLD_CELL_U(cell_col);
    int32_t v0 = ALD_OVERWORLD_CELL_V(cell_row);
    int32_t u1 = u0 + ALD_OVERWORLD_CELL_W - 1;
    int32_t v1 = v0 + ALD_OVERWORLD_CELL_H - 1;
    int32_t x00 = (int16_t)(sxy[v00] & 0xFFFF);
    int32_t y00 = (int16_t)(sxy[v00] >> 16);
    int32_t x10 = (int16_t)(sxy[v10] & 0xFFFF);
    int32_t y10 = (int16_t)(sxy[v10] >> 16);
    int32_t x01 = (int16_t)(sxy[v01] & 0xFFFF);
    int32_t y01 = (int16_t)(sxy[v01] >> 16);
    int32_t x11 = (int16_t)(sxy[v11] & 0xFFFF);
    int32_t y11 = (int16_t)(sxy[v11] >> 16);
    int32_t visible;
    uint8_t r;
    uint8_t g;
    uint8_t b;

    gte_ldsxy3(sxy[v00], sxy[v01], sxy[v11]);
    gte_nclip();
    gte_stopz(&visible);
    if (visible <= 0) {
        return 1;
    }

    bounds.x[0] = x00; bounds.x[1] = x10; bounds.x[2] = x01; bounds.x[3] = x11;
    bounds.y[0] = y00; bounds.y[1] = y10; bounds.y[2] = y01; bounds.y[3] = y11;
    bounds.depth = (sz[v00] + sz[v10] + sz[v01] + sz[v11]) >> 2;
    bounds.shade = shade;
    if (outside_screen_quad(&bounds)) {
        return 1;
    }

    fog_shade(
        bounds.depth, shade, style->emissive,
        style->r, style->g, style->b, &r, &g, &b
    );

    poly = (POLY_FT4 *)allocate_primitive(
        &renderer, depth_to_ot(bounds.depth + style->bias), sizeof(POLY_FT4)
    );
    if (poly == NULL) {
        return 0;
    }
    setPolyFT4(poly);
    setRGB0(poly, r, g, b);
    /* PS1 strip order: TL, TR, BL, BR. */
    setXY4(poly, x00, y00, x10, y10, x01, y01, x11, y11);
    setUV4(poly, u0, v0, u1, v0, u0, v1, u1, v1);
    poly->tpage = overworld_tpage;
    poly->clut = overworld_clut;
    ++mesh_emitted;
    return 1;
}

/* Projects one 9x9 chunk (81 verts) in a single GTE batch, then emits its
 * 8x8 quads.  Chunks whose centre falls behind the camera or beyond the
 * Grey Wind fog are skipped entirely, transforms included. */
static void draw_overworld_chunk(
    const RenderView *view, const AldGame *game, int32_t chunk_x, int32_t chunk_y
) {
    int32_t base_x = chunk_x * ALD_OW_CHUNK_TILES;
    int32_t base_y = chunk_y * ALD_OW_CHUNK_TILES;
    AldVec3 centre;
    int32_t vc[3];
    const uint8_t *biome = overworld_tile_biome();
    const uint8_t *cell_col = overworld_tile_cell_col();
    const uint8_t *cell_row = overworld_tile_cell_row();
    const uint8_t *tile_shade = overworld_tile_shade();
    const uint8_t *chunk_water = overworld_chunk_water();
    int32_t li;
    int32_t lj;
    int32_t k = 0;

    centre.x = ALD_FX(-ALD_OW_HALF + (base_x + ALD_OW_CHUNK_TILES / 2) *
        ALD_OW_SPACING);
    centre.y = 0;
    centre.z = ALD_FX(-ALD_OW_HALF + (base_y + ALD_OW_CHUNK_TILES / 2) *
        ALD_OW_SPACING);
    view_offset(view, &centre, vc);
    if (vc[2] < -CULL_BEHIND || vc[2] > fog_cull_far + 120) {
        return;
    }
    /* Wide side frustum, plus the chunk half-diagonal (113 units at 20-unit
     * spacing) so no visible sliver of the chunk is dropped. */
    if (ald_abs(vc[0]) > vc[2] + CULL_SIDE + 120) {
        return;
    }

    /* Gather the chunk's 9x9 vertices into a contiguous batch. */
    for (lj = 0; lj <= ALD_OW_CHUNK_TILES; ++lj) {
        for (li = 0; li <= ALD_OW_CHUNK_TILES; ++li) {
            int32_t index = (base_y + lj) * ALD_OW_GRID_N + base_x + li;
            ow_chunk_verts[k] = ow_verts[index];
            ow_flat_chunk_verts[k] = ow_flat_verts[index];
            ++k;
        }
    }
    project_batch(ow_chunk_verts, OW_CHUNK_VERTS, 0, ow_sxy, ow_sz);
    if (chunk_water[chunk_y * ALD_OW_CHUNK_N + chunk_x]) {
        project_batch(ow_flat_chunk_verts, OW_CHUNK_VERTS, 0,
            ow_flat_sxy, ow_flat_sz);
    }

    for (lj = 0; lj < ALD_OW_CHUNK_TILES; ++lj) {
        for (li = 0; li < ALD_OW_CHUNK_TILES; ++li) {
            int32_t gi = base_x + li;
            int32_t gj = base_y + lj;
            int32_t tile = gj * ALD_OW_TILE_N + gi;
            int32_t v00 = lj * (ALD_OW_CHUNK_TILES + 1) + li;
            int32_t v10 = v00 + 1;
            int32_t v01 = v00 + ALD_OW_CHUNK_TILES + 1;
            int32_t v11 = v01 + 1;
            int32_t cell_c = cell_col[tile];
            int32_t cell_r = cell_row[tile];
            int32_t tile_biome = biome[tile];
            int32_t is_water = tile_biome == ALD_OW_BIOME_WATER_DEEP ||
                tile_biome == ALD_OW_BIOME_WATER_SHALLOW ||
                tile_biome == ALD_OW_BIOME_WATER_FOAM;
            const uint32_t *tile_sxy = is_water ? ow_flat_sxy : ow_sxy;
            const int32_t *tile_sz = is_water ? ow_flat_sz : ow_sz;

            if (tile_sz[v00] < NEAR_CLIP || tile_sz[v10] < NEAR_CLIP ||
                tile_sz[v01] < NEAR_CLIP || tile_sz[v11] < NEAR_CLIP) {
                continue;
            }
            if (((tile_sz[v00] + tile_sz[v10] + tile_sz[v01] + tile_sz[v11]) >> 2)
                > fog_cull_far) {
                continue;
            }
            if (tile_biome == ALD_OW_BIOME_WATER_FOAM) {
                /* Surf breathes: alternate between foam and open shallow
                 * water every quarter second. */
                cell_c = ((game->frame >> 4) & 1) ? 2 : 1;
                cell_r = 1;
            }
            if (!emit_terrain_tile(
                &ow_biome_styles[tile_biome], tile_sxy, tile_sz,
                v00, v10, v01, v11, tile_shade[tile], cell_c, cell_r
            )) {
                return;
            }
        }
    }
}

/* ------------------------------------------------------------------------ */
/* Baked overworld foliage, scree & settlement silhouettes (Step 2.2)       */
/* ------------------------------------------------------------------------ */

enum {
    OPS_TRUNK = 0,      /* timber trunk / branch */
    OPS_PINE,           /* textured pine canopy */
    OPS_DEAD,           /* Mournlands dead wood */
    OPS_ROCK,           /* scree boulders */
    OPS_HALL,           /* settlement ashlar hall */
    OPS_ROOF,           /* slate gable roof */
    OPS_COUNT
};

/* Builder state for the chunk currently being baked (init time only). */
static int32_t ow_prop_start_vert;
static int32_t ow_prop_start_face;
static int32_t ow_prop_min[3];
static int32_t ow_prop_max[3];

static void ow_prop_begin_chunk(int32_t cx, int32_t cy) {
    int32_t a;
    ow_prop_current_chunk = cy * ALD_OW_CHUNK_N + cx;
    ow_prop_start_vert = ow_prop_vert_count;
    ow_prop_start_face = ow_prop_face_count;
    ow_prop_chunks[ow_prop_current_chunk].vert_count = 0;
    ow_prop_chunks[ow_prop_current_chunk].face_count = 0;
    for (a = 0; a < 3; ++a) {
        ow_prop_min[a] = 32000;
        ow_prop_max[a] = -32000;
    }
}

static void ow_prop_end_chunk(void) {
    OwPropChunk *chunk = &ow_prop_chunks[ow_prop_current_chunk];
    int32_t vert_count = ow_prop_vert_count - ow_prop_start_vert;
    int32_t centre[3];
    int32_t radius = 0;
    int32_t i;
    int32_t a;

    if (vert_count <= 0) {
        return;
    }
    chunk->start_vert = (int16_t)ow_prop_start_vert;
    chunk->vert_count = (int16_t)vert_count;
    chunk->start_face = (int16_t)ow_prop_start_face;
    chunk->face_count = (int16_t)(ow_prop_face_count - ow_prop_start_face);
    for (a = 0; a < 3; ++a) {
        centre[a] = (ow_prop_min[a] + ow_prop_max[a]) / 2;
    }
    chunk->centre.x = ALD_FX(centre[0]);
    chunk->centre.y = ALD_FX(centre[1]);
    chunk->centre.z = ALD_FX(centre[2]);
    for (i = 0; i < vert_count; ++i) {
        const SVECTOR *vertex = &ow_prop_verts[ow_prop_start_vert + i];
        int32_t coords[3];
        int32_t dx;
        int32_t dy;
        int32_t dz;
        int32_t d;
        coords[0] = vertex->vx;
        coords[1] = vertex->vy;
        coords[2] = vertex->vz;
        for (a = 0; a < 3; ++a) {
            if (coords[a] < ow_prop_min[a]) {
                ow_prop_min[a] = coords[a];
            }
            if (coords[a] > ow_prop_max[a]) {
                ow_prop_max[a] = coords[a];
            }
        }
        dx = vertex->vx - centre[0];
        dy = vertex->vy - centre[1];
        dz = vertex->vz - centre[2];
        d = (int32_t)ald_isqrt((uint32_t)(dx * dx + dy * dy + dz * dz));
        if (d > radius) {
            radius = d;
        }
    }
    chunk->radius = radius + 8;
}

/* Bakes one axis-aligned tapered prism standing on `ground_y` (world units,
 * negative Y up).  Top ring uses tx/tz, bottom ring bx/bz. */
static void ow_prop_add_prism(
    int32_t cx, int32_t ground_y, int32_t cz,
    int32_t tx, int32_t tz, int32_t bx, int32_t bz, int32_t hy,
    int32_t style
) {
    int32_t cy = ground_y - hy;
    int32_t start;
    int32_t i;
    int32_t f;
    int32_t coords[3];
    int32_t a;

    if (ow_prop_vert_count + 8 > OW_PROP_MAX_VERTS ||
        ow_prop_face_count + 6 > OW_PROP_MAX_FACES) {
        return;
    }
    start = ow_prop_vert_count;
    ow_prop_verts[start + 0].vx = -tx; ow_prop_verts[start + 0].vy = -hy; ow_prop_verts[start + 0].vz = -tz;
    ow_prop_verts[start + 1].vx =  tx; ow_prop_verts[start + 1].vy = -hy; ow_prop_verts[start + 1].vz = -tz;
    ow_prop_verts[start + 2].vx =  bx; ow_prop_verts[start + 2].vy =  hy; ow_prop_verts[start + 2].vz = -bz;
    ow_prop_verts[start + 3].vx = -bx; ow_prop_verts[start + 3].vy =  hy; ow_prop_verts[start + 3].vz = -bz;
    ow_prop_verts[start + 4].vx = -tx; ow_prop_verts[start + 4].vy = -hy; ow_prop_verts[start + 4].vz =  tz;
    ow_prop_verts[start + 5].vx =  tx; ow_prop_verts[start + 5].vy = -hy; ow_prop_verts[start + 5].vz =  tz;
    ow_prop_verts[start + 6].vx =  bx; ow_prop_verts[start + 6].vy =  hy; ow_prop_verts[start + 6].vz =  bz;
    ow_prop_verts[start + 7].vx = -bx; ow_prop_verts[start + 7].vy =  hy; ow_prop_verts[start + 7].vz =  bz;
    for (i = 0; i < 8; ++i) {
        ow_prop_verts[start + i].pad = 0;
        ow_prop_verts[start + i].vx = (int16_t)(ow_prop_verts[start + i].vx + cx);
        ow_prop_verts[start + i].vy = (int16_t)(ow_prop_verts[start + i].vy + cy);
        ow_prop_verts[start + i].vz = (int16_t)(ow_prop_verts[start + i].vz + cz);
        coords[0] = ow_prop_verts[start + i].vx;
        coords[1] = ow_prop_verts[start + i].vy;
        coords[2] = ow_prop_verts[start + i].vz;
        for (a = 0; a < 3; ++a) {
            if (coords[a] < ow_prop_min[a]) {
                ow_prop_min[a] = coords[a];
            }
            if (coords[a] > ow_prop_max[a]) {
                ow_prop_max[a] = coords[a];
            }
        }
    }
    ow_prop_vert_count += 8;
    for (f = 0; f < 6; ++f) {
        OwPropFace *face = &ow_prop_faces[ow_prop_face_count++];
        face->v0 = (int16_t)(start + box_faces[f].v0);
        face->v1 = (int16_t)(start + box_faces[f].v1);
        face->v2 = (int16_t)(start + box_faces[f].v2);
        face->v3 = (int16_t)(start + box_faces[f].v3);
        face->sides = box_faces[f].sides;
        face->shade = box_faces[f].shade;
        face->style = (uint8_t)style;
        face->pad = 0;
    }
}

static int32_t ow_prop_near_marker(int32_t wx, int32_t wz, int32_t radius) {
    const AldOverworldMarker *markers = overworld_markers();
    int32_t i;
    int32_t limit = radius * radius;

    for (i = 0; i < ALD_OW_SETTLEMENT_COUNT; ++i) {
        int32_t dx = wx - markers[i].world_x;
        int32_t dz = wz - markers[i].world_z;
        if (dx * dx + dz * dz < limit) {
            return 1;
        }
    }
    for (i = 0; i < ALD_OW_RUIN_COUNT; ++i) {
        int32_t k = ALD_OW_SETTLEMENT_COUNT + i;
        int32_t dx = wx - markers[k].world_x;
        int32_t dz = wz - markers[k].world_z;
        if (dx * dx + dz * dz < limit) {
            return 1;
        }
    }
    return 0;
}

/* Builds the realm's 3D silhouettes once: stratified deterministic pines,
 * Mournland dead trees, mountain scree and one ashlar hall per settlement.
 * Everything is world-space static geometry, grouped by terrain chunk. */
static void build_overworld_props(void) {
    const AldOverworldMarker *markers = overworld_markers();
    const uint8_t *biome = overworld_tile_biome();
    int32_t cx;
    int32_t cy;
    int32_t u;
    int32_t v;
    int32_t i;

    ow_prop_styles[OPS_TRUNK] = make_style(MAT_ENV_STONE, 86, 76, 66, 0, BIAS_NONE);
    ow_prop_styles[OPS_PINE] = make_style(MAT_OW_FOREST, 76, 102, 74, 0, BIAS_NONE);
    ow_prop_styles[OPS_DEAD] = make_style(MAT_ENV_STONE, 78, 68, 64, 0, BIAS_NONE);
    ow_prop_styles[OPS_ROCK] = make_style(MAT_OW_ROCK, 112, 110, 106, 0, BIAS_NONE);
    ow_prop_styles[OPS_HALL] = make_style(MAT_ENV_STONE, 132, 126, 120, 0, BIAS_NONE);
    ow_prop_styles[OPS_ROOF] = make_style(MAT_OW_ROCK, 84, 80, 82, 0, BIAS_NONE);
    ow_prop_vert_count = 0;
    ow_prop_face_count = 0;

    for (cy = 0; cy < ALD_OW_CHUNK_N; ++cy) {
        for (cx = 0; cx < ALD_OW_CHUNK_N; ++cx) {
            int32_t trees = 0;
            int32_t rocks = 0;
            ow_prop_begin_chunk(cx, cy);

            for (v = 0; v < 4; ++v) {
                for (u = 0; u < 4; ++u) {
                    uint32_t h1 = tex_hash(cx * 4 + u, cy * 4 + v, 41286);
                    uint32_t h2 = tex_hash(cx * 4 + u, cy * 4 + v, 41287);
                    uint32_t h3 = tex_hash(cx * 4 + u, cy * 4 + v, 41288);
                    int32_t wx = -ALD_OW_HALF +
                        (cx * ALD_OW_CHUNK_TILES + u * 2) * ALD_OW_SPACING +
                        (int32_t)(h1 & 31u);
                    int32_t wz = -ALD_OW_HALF +
                        (cy * ALD_OW_CHUNK_TILES + v * 2) * ALD_OW_SPACING +
                        (int32_t)((h1 >> 5) & 31u);
                    int32_t ax = (wx + ALD_OW_HALF) / ALD_OW_ATLAS_SCALE;
                    int32_t az = (wz + ALD_OW_HALF) / ALD_OW_ATLAS_SCALE;
                    int32_t ground = overworld_height_at(ALD_FX(wx), ALD_FX(wz));
                    int32_t tile_x = (wx + ALD_OW_HALF) / ALD_OW_SPACING;
                    int32_t tile_y = (wz + ALD_OW_HALF) / ALD_OW_SPACING;
                    int32_t tile_biome;
                    int32_t mourn = ax > 62 && az > 74;
                    int32_t mountain = ax > 58 && az < 32;
                    int32_t keep;

                    if (tile_x < 0) {
                        tile_x = 0;
                    } else if (tile_x >= ALD_OW_TILE_N) {
                        tile_x = ALD_OW_TILE_N - 1;
                    }
                    if (tile_y < 0) {
                        tile_y = 0;
                    } else if (tile_y >= ALD_OW_TILE_N) {
                        tile_y = ALD_OW_TILE_N - 1;
                    }
                    tile_biome = biome[tile_y * ALD_OW_TILE_N + tile_x];
                    if (tile_biome != ALD_OW_BIOME_FOREST &&
                        tile_biome != ALD_OW_BIOME_GRASS &&
                        tile_biome != ALD_OW_BIOME_ASH) {
                        continue;
                    }
                    if (ground < 4 || trees >= 10 ||
                        overworld_road_near(wx, wz, 26) ||
                        ow_prop_near_marker(wx, wz, 55)) {
                        continue;
                    }
                    keep = tile_biome == ALD_OW_BIOME_FOREST ? 228 :
                        mourn ? 64 : mountain ? 18 : 52;
                    if ((h2 & 255u) >= (uint32_t)keep) {
                        continue;
                    }
                    if (mourn || tile_biome == ALD_OW_BIOME_ASH) {
                        int32_t th = 70 + (int32_t)(h3 & 31u);
                        ow_prop_add_prism(wx, -ground, wz, 5, 5, 7, 7, th, OPS_DEAD);
                        ow_prop_add_prism(wx + 10, -ground - th * 2 / 3, wz,
                            3, 3, 3, 3, 12, OPS_DEAD);
                    } else {
                        int32_t th = 90 + (int32_t)(h3 & 63u);
                        ow_prop_add_prism(wx, -ground, wz, 5, 5, 7, 7, th / 2, OPS_TRUNK);
                        ow_prop_add_prism(wx, -ground - th, wz,
                            4, 4, 20, 20, th / 2 + 20, OPS_PINE);
                    }
                    ++trees;
                }
            }

            /* Scree and mountain boulders on a sparser 2x2 jitter grid. */
            for (v = 0; v < 2; ++v) {
                for (u = 0; u < 2; ++u) {
                    uint32_t h1 = tex_hash(cx * 2 + u + 200, cy * 2 + v + 200, 41301);
                    uint32_t h2 = tex_hash(cx * 2 + u + 200, cy * 2 + v + 200, 41302);
                    int32_t wx = -ALD_OW_HALF +
                        (cx * ALD_OW_CHUNK_TILES + u * 4) * ALD_OW_SPACING +
                        (int32_t)(h1 & 63u);
                    int32_t wz = -ALD_OW_HALF +
                        (cy * ALD_OW_CHUNK_TILES + v * 4) * ALD_OW_SPACING +
                        (int32_t)((h1 >> 6) & 63u);
                    int32_t ax = (wx + ALD_OW_HALF) / ALD_OW_ATLAS_SCALE;
                    int32_t az = (wz + ALD_OW_HALF) / ALD_OW_ATLAS_SCALE;
                    int32_t ground = overworld_height_at(ALD_FX(wx), ALD_FX(wz));
                    int32_t keep = (ax > 58 && az < 32) ? 140 : (az > 74 ? 64 : 38);
                    int32_t size;

                    if (ground < 4 || rocks >= 4 ||
                        overworld_road_near(wx, wz, 24) ||
                        ow_prop_near_marker(wx, wz, 48) ||
                        (h2 & 255u) >= (uint32_t)keep) {
                        continue;
                    }
                    size = 12 + (int32_t)(h2 & 15u);
                    ow_prop_add_prism(wx, -ground, wz,
                        size / 2, size / 2, size, size, size / 2 + 6, OPS_ROCK);
                    ++rocks;
                }
            }

            /* One miniature ashlar hall + slate roof per canonical settlement,
             * set just north of its gate so the 3D gate reads as the entrance.
             * Baked inside its own chunk so vertex ranges stay contiguous. */
            for (i = 0; i < ALD_OW_SETTLEMENT_COUNT; ++i) {
                int32_t sx = markers[i].world_x;
                int32_t sz = markers[i].world_z - 55;
                int32_t ground;
                int32_t chunk_x = (markers[i].world_x + ALD_OW_HALF) /
                    (ALD_OW_CHUNK_TILES * ALD_OW_SPACING);
                int32_t chunk_y = (markers[i].world_z + ALD_OW_HALF) /
                    (ALD_OW_CHUNK_TILES * ALD_OW_SPACING);
                if (chunk_x != cx || chunk_y != cy) {
                    continue;
                }
                ground = overworld_height_at(ALD_FX(sx), ALD_FX(sz));
                ow_prop_add_prism(sx, -ground, sz,
                    22, 16, 24, 18, 32, OPS_HALL);
                ow_prop_add_prism(sx, -ground - 64, sz,
                    2, 2, 27, 21, 18, OPS_ROOF);
                if (i == 0 || i == 1 || i == 2 || i == 5 || i == 11) {
                    /* Capital, gate-towns, stronghold, Velmora: towers. */
                    ow_prop_add_prism(sx - 34, -ground, sz,
                        9, 9, 10, 10, 52, OPS_HALL);
                    ow_prop_add_prism(sx + 34, -ground, sz,
                        9, 9, 10, 10, 52, OPS_HALL);
                }
            }
            ow_prop_end_chunk();
        }
    }
}

/* Per-frame prop render: cull each baked chunk by its bounding sphere and
 * region fog, project all its vertices in one gte_rtpt batch, then emit its
 * faces as single POLY_FT4/POLY_F3 primitives. */
static void draw_overworld_props(const RenderView *view) {
    MATRIX mv;
    int32_t chunk_index;

    make_view_matrix(view, &mv);
    for (chunk_index = 0; chunk_index < OW_PROP_CHUNKS; ++chunk_index) {
        const OwPropChunk *chunk = &ow_prop_chunks[chunk_index];
        int32_t centre[3];
        int32_t face_index;

        if (chunk->vert_count == 0) {
            continue;
        }
        view_offset(view, &chunk->centre, centre);
        if (centre[2] < -CULL_BEHIND - chunk->radius ||
            centre[2] > fog_cull_far + chunk->radius ||
            ald_abs(centre[0]) > centre[2] + CULL_SIDE + chunk->radius) {
            continue;
        }
        gte_SetRotMatrix(&mv);
        gte_SetTransMatrix(&mv);
        project_batch(&ow_prop_verts[chunk->start_vert], chunk->vert_count,
            chunk->start_vert, ow_prop_sxy, ow_prop_sz);

        for (face_index = 0; face_index < chunk->face_count; ++face_index) {
            const OwPropFace *face =
                &ow_prop_faces[chunk->start_face + face_index];
            const MeshStyle *style = &ow_prop_styles[face->style];
            const AldMaterial *mat = &materials[style->material];
            int32_t indices[4];
            int32_t count = face->sides == 3 ? 3 : 4;
            int32_t in_front = 0;
            int32_t j;
            int32_t ok = 1;

            indices[0] = face->v0;
            indices[1] = face->v1;
            indices[2] = face->v2;
            indices[3] = face->v3;
            for (j = 0; j < count; ++j) {
                if (ow_prop_sz[indices[j]] >= NEAR_CLIP) {
                    ++in_front;
                }
            }
            if (in_front == count) {
                if (count == 4) {
                    ok = emit_projected_quad(
                        style, 0, mat, ow_prop_sxy, ow_prop_sz,
                        indices[0], indices[1], indices[2], indices[3],
                        face->shade
                    );
                } else {
                    ok = emit_projected_triangle(
                        style, 0, mat, ow_prop_sxy, ow_prop_sz,
                        indices, 0, 1, 2, face->shade
                    );
                }
            } else if (in_front > 0) {
                ok = emit_clipped_face(
                    style, 0, mat, &mv, ow_prop_verts, indices, count,
                    face->shade
                );
            } else {
                continue;
            }
            if (!ok) {
                return;
            }
        }
    }
}

/* ------------------------------------------------------------------------ */
/* Overworld gates & roaming encounters (Step 2.3)                          */
/* ------------------------------------------------------------------------ */

/* One gothic ashlar entry gate (two towers, arch-trim lintel, battlement cap,
 * glowing keystone and Far Lantern flame) at each canonical portal coordinate.
 * Built from 5 prisms + 1 billboard, frustum-culled before any GTE work. */
static void draw_overworld_gates(const RenderView *view, const AldGame *game) {
    RenderContext *context = &renderer;
    MeshStyle stone = make_style(MAT_ENV_STONE, 118, 112, 116, 0, BIAS_NONE);
    MeshStyle arch = make_style(MAT_ENV_ARCH, 126, 118, 116, 0, BIAS_NONE);
    MeshStyle cap = make_style(MAT_ENV_STONE, 134, 126, 124, 0, BIAS_NONE);
    int32_t i;

    for (i = 0; i < portal_count(); ++i) {
        const AldPortal *portal = portal_at_index(i);
        AldVec3 base;
        AldVec3 flame;
        SpriteCell cell;
        int32_t vc[3];
        int32_t ground_y;
        int32_t pulse;
        int32_t dist;

        if (portal == NULL) {
            continue;
        }
        base.x = ALD_FX(portal->world_x);
        base.z = ALD_FX(portal->world_z);
        base.y = ALD_FX(-overworld_height_at(base.x, base.z));
        view_offset(view, &base, vc);
        if (vc[2] < -60 || vc[2] > FOG_FAR ||
            ald_abs(vc[0]) > vc[2] + CULL_SIDE + 100) {
            continue;
        }
        ground_y = ALD_TO_UNITS(base.y);

        /* Ashlar towers flanking a 50-unit opening. */
        draw_prism(view, portal->world_x - 40, ground_y - 60,
            portal->world_z, 0, 0, 0, 15, 16, 15, 16, 60, stone);
        draw_prism(view, portal->world_x + 40, ground_y - 60,
            portal->world_z, 0, 0, 0, 15, 16, 15, 16, 60, stone);
        /* Arch-trim lintel and crenellated cap. */
        draw_prism(view, portal->world_x, ground_y - 126,
            portal->world_z, 0, 0, 0, 64, 14, 64, 14, 10, arch);
        draw_prism(view, portal->world_x, ground_y - 142,
            portal->world_z, 0, 0, 0, 68, 16, 68, 16, 5, cap);

        /* The keystone brightens as the knight approaches and CROSS lights up. */
        pulse = (game->portal_index == i) ? 255 :
            (160 + (int32_t)((game->frame >> 3) & 31));
        draw_box(view, portal->world_x, ground_y - 126,
            portal->world_z - 18, 0, 0, 0, 7, 9, 7,
            GLOW((portal->gate_tint[0] * pulse) >> 8,
                 (portal->gate_tint[1] * pulse) >> 8,
                 (portal->gate_tint[2] * pulse) >> 8));

        if (vc[2] < 1200) {
            flame.x = base.x;
            flame.y = base.y - ALD_FX(150);
            flame.z = base.z;
            sprite_cell_set(
                &cell, fx_tpage, fx_clut,
                ALD_FX_CELL_U(ALD_FX_COL_FLAME0 + ((game->frame >> 2) & 3)),
                ALD_FX_CELL_V(ALD_FX_ROW_FLAME),
                ALD_FX_CELL_W, ALD_FX_CELL_H
            );
            draw_billboard(view, &flame, 16, 38, &cell, 0,
                portal->gate_tint[0], portal->gate_tint[1],
                portal->gate_tint[2], BIAS_EFFECT);
        }

        dist = ald_length_xz(
            base.x - view->eye.x, base.z - view->eye.z) >> 12;
        if (dist < 380) {
            int32_t sx;
            int32_t sy;
            if (project_point(view, &base, 180, &sx, &sy)) {
                draw_text(context,
                    sx - text_width(portal->name) / 2, sy,
                    HUD_TEXT_SLOT, portal->name);
            }
        }
    }
}

/* Wraiths pacing the canonical roads.  They share the sentinel atlas with an
 * undead tint and pull the knight into a local encounter on contact. */
static void draw_overworld_encounters(const RenderView *view,
                                      const AldGame *game) {
    int32_t i;

    for (i = 0; i < encounter_count(); ++i) {
        const AldEncounter *encounter = encounter_at_index(i);
        AldVec3 base;
        SpriteCell cell;
        int32_t vc[3];
        int32_t ex;
        int32_t ez;
        int32_t frame;
        int32_t suppressed;

        if (encounter == NULL) {
            continue;
        }
        encounter_position(encounter, game->frame, &ex, &ez);
        base.x = ex;
        base.z = ez;
        base.y = ALD_FX(-overworld_height_at(ex, ez));
        view_offset(view, &base, vc);
        if (vc[2] < -40 || vc[2] > FOG_FAR ||
            ald_abs(vc[0]) > vc[2] + CULL_SIDE) {
            continue;
        }
        frame = ALD_ENEMY_FRAME(ALD_ENEMY_ROW_FRONT,
            ((game->frame + i * 9) >> 4) & 1 ?
                ALD_ENEMY_COL_MARCH_RIGHT : ALD_ENEMY_COL_IDLE_FRONT);
        sprite_cell_set(
            &cell, enemy_tpage[ald_enemy_frame_page[frame]], enemy_clut,
            (int32_t)ald_enemy_frame_u[frame] + ALD_ENEMY_CONTENT_U,
            (int32_t)ald_enemy_frame_v[frame] + ALD_ENEMY_CONTENT_V,
            ALD_ENEMY_CONTENT_W, ALD_ENEMY_CONTENT_H
        );
        suppressed = encounter_suppressed(i);
        draw_billboard(view, &base, 26, 92, &cell, 0,
            suppressed ? (encounter->tint[0] >> 1) : encounter->tint[0],
            suppressed ? (encounter->tint[1] >> 1) : encounter->tint[1],
            suppressed ? (encounter->tint[2] >> 1) : encounter->tint[2],
            BIAS_NONE);
    }
}

/* Canonical settlement/ruin icons standing on their atlas coordinates. */
static void draw_overworld_markers(const RenderView *view) {
    RenderContext *context = &renderer;
    const AldOverworldMarker *markers = overworld_markers();
    int32_t i;

    for (i = 0; i < ALD_OW_MARKER_COUNT; ++i) {
        const AldOverworldMarker *marker = &markers[i];
        AldVec3 base;
        int32_t vc[3];
        SpriteCell cell;
        int32_t dist;

        base.x = ALD_FX(marker->world_x);
        base.z = ALD_FX(marker->world_z);
        base.y = ALD_FX(
            -overworld_height_at(base.x, base.z));
        view_offset(view, &base, vc);
        if (vc[2] < -60 || vc[2] > FOG_FAR) {
            continue;
        }
        if (ald_abs(vc[0]) > vc[2] + CULL_SIDE) {
            continue;
        }

        sprite_cell_set(
            &cell, icons_tpage, icons_clut,
            ALD_OVERWORLD_ICONS_CELL_U(marker->icon),
            ALD_OVERWORLD_ICONS_CELL_V(ALD_OVERWORLD_ICONS_ROW_ICON),
            ALD_OVERWORLD_ICONS_CELL_W, ALD_OVERWORLD_ICONS_CELL_H
        );
        /* A gate marker's crest hovers above the arch instead of filling it. */
        if (portal_at_atlas(marker->atlas_x, marker->atlas_y) != NULL) {
            AldVec3 crest = base;
            crest.y -= ALD_FX(140);
            draw_billboard(view, &crest, 22, 54, &cell, 0,
                128, 128, 128, BIAS_NONE);
            /* The gate itself names the place. */
            continue;
        }
        draw_billboard(view, &base, 30, 74, &cell, 0,
            128, 128, 128, BIAS_NONE);

        /* Naming the place when the knight draws near. */
        dist = ald_length_xz(
            base.x - view->eye.x, base.z - view->eye.z) >> 12;
        if (dist < 380 && marker->name != NULL &&
            strlen(marker->name) <= 30) {
            int32_t sx;
            int32_t sy;
            if (project_point(view, &base, 92, &sx, &sy)) {
                draw_text(
                    context, sx - text_width(marker->name) / 2, sy,
                    HUD_TEXT_SLOT, marker->name);
            }
        }
    }
}

static void draw_overworld(const RenderView *view, const AldGame *game) {
    MATRIX mv;
    int32_t chunk_x;
    int32_t chunk_y;

    make_view_matrix(view, &mv);
    gte_SetRotMatrix(&mv);
    gte_SetTransMatrix(&mv);

    for (chunk_y = 0; chunk_y < ALD_OW_CHUNK_N; ++chunk_y) {
        for (chunk_x = 0; chunk_x < ALD_OW_CHUNK_N; ++chunk_x) {
            draw_overworld_chunk(view, game, chunk_x, chunk_y);
        }
    }
    draw_overworld_props(view);
    draw_overworld_encounters(view, game);
    draw_overworld_gates(view, game);
    draw_overworld_markers(view);
}

/* Floating combat cue that drifts up from whoever it concerns. */
static void render_status_cue(const RenderView *view, const AldGame *game) {
    const char *cue = NULL;
    const AldVec3 *anchor = &game->player.position;
    int32_t lift = 195;
    int32_t x;
    int32_t y;
    int32_t rise;

    switch (game->status) {
    case ALD_STATUS_DODGE:
        cue = "DODGE";
        break;
    case ALD_STATUS_GUARD:
        cue = "GUARD";
        break;
    case ALD_STATUS_VICTORY:
        cue = "VICTORY";
        break;
    case ALD_STATUS_COUNTER:
        cue = "COUNTER!";
        anchor = &game->enemy.position;
        lift = 205;
        break;
    default:
        break;
    }
    if (cue == NULL || game->status_time <= 0 ||
        !project_point(view, anchor, lift, &x, &y)) {
        return;
    }
    rise = (game->status_total - game->status_time) >> 1;
    if (rise > 24) {
        rise = 24;
    }
    x = ald_clamp(x - text_width(cue) / 2, 4, ALD_SCREEN_W - text_width(cue) - 4);
    y = ald_clamp(y - rise, 4, ALD_SCREEN_H - 12);
    draw_text(&renderer, x, y, HUD_TEXT_SLOT, cue);
}

/* Small decimal formatter for the profiler readout (HUD only, a few
 * divisions per frame; never used in a vertex/triangle hot loop). */
static void append_decimal(char **cursor, int32_t value, int32_t min_digits) {
    char reversed[8];
    int32_t count = 0;
    int32_t digits;
    int32_t i;

    if (value < 0) {
        value = -value;
    }
    do {
        reversed[count++] = (char)('0' + (value % 10));
        value /= 10;
    } while (value > 0);
    digits = count;
    while (digits < min_digits) {
        *(*cursor)++ = '0';
        ++digits;
    }
    for (i = count - 1; i >= 0; --i) {
        *(*cursor)++ = reversed[i];
    }
}

static void format_profiler_line(
    char *out, const char *label, int32_t value, int32_t min_digits,
    const char *suffix
) {
    char *cursor = out;
    const char *p;
    for (p = label; *p != '\0'; ++p) {
        *cursor++ = *p;
    }
    append_decimal(&cursor, value, min_digits);
    for (p = suffix; *p != '\0'; ++p) {
        *cursor++ = *p;
    }
    *cursor = '\0';
}

/* Compact top-right debug readout over a dark backing tile:
 *     CPU:123/262   (HBlank scanlines used by game_update()+render_draw();
 *                    NTSC frame = 262 lines, >262 drops to 30 FPS)
 *     PRIMS:1234    (GPU primitives submitted that frame)
 * SELECT toggles it (see render_profiler_poll). */
static void render_profiler_hud(RenderContext *context) {
    char cpu_line[20];
    char prim_line[20];
    int32_t cpu_width;
    int32_t prim_width;
    int32_t width;
    int32_t x;

    if (!profiler_visible) {
        return;
    }
    format_profiler_line(
        cpu_line, "CPU:", profiler_scanlines_shown, 3, "/262"
    );
    format_profiler_line(prim_line, "PRIMS:", profiler_prims_shown, 1, "");
    cpu_width = text_width(cpu_line);
    prim_width = text_width(prim_line);
    width = (cpu_width > prim_width ? cpu_width : prim_width) + 4;
    x = ALD_SCREEN_W - width - 4;
    draw_tile(context, x, 2, width, 20, HUD_BACK_SLOT, 16, 18, 24);
    draw_text(context, x + 2, 4, HUD_TEXT_SLOT, cpu_line);
    draw_text(context, x + 2, 13, HUD_TEXT_SLOT, prim_line);
}

/* One HUD piece from the ui atlas, sampled through an authored artwork rect
 * (ALD_UI_*_U/_V/_W/_H) instead of the whole padded 128x64 cell: the cell is
 * mostly empty padding, so stretching all of it into a small quad left the
 * gothic artwork a few texels wide.  `mirror` flips the piece horizontally. */
static void draw_ui_art(
    int32_t x, int32_t y, int32_t w, int32_t h,
    int32_t u, int32_t v, int32_t uw, int32_t vh, int32_t mirror
) {
    POLY_FT4 *poly = (POLY_FT4 *)allocate_primitive(
        &renderer, HUD_TEXT_SLOT, sizeof(POLY_FT4)
    );
    int32_t u0 = u;
    int32_t u1 = u + uw - 1;
    int32_t v0 = v;
    int32_t v1 = v + vh - 1;
    if (poly == NULL) {
        return;
    }
    setPolyFT4(poly);
    setRGB0(poly, 128, 128, 128);
    setXY4(poly, x, y, x + w - 1, y, x, y + h - 1, x + w - 1, y + h - 1);
    if (mirror) {
        setUV4(poly, u1, v0, u0, v0, u1, v1, u0, v1);
    } else {
        setUV4(poly, u0, v0, u1, v0, u0, v1, u1, v1);
    }
    poly->tpage = ui_tpage;
    poly->clut = ui_clut;
}

/* Gothic interaction prompt: dark backing in slot 2, thin gold border in
 * slot 1, text last in slot 0 (see the HUD ordering rule in WORK.md). */
static void draw_prompt_panel(const char *prompt) {
    RenderContext *context = &renderer;
    int32_t width = text_width(prompt) + 20;
    int32_t x = ALD_SCREEN_W / 2 - width / 2;
    int32_t y = 200;

    draw_tile(context, x, y, width, 16, HUD_BACK_SLOT, 12, 14, 22);
    draw_tile(context, x, y, width, 1, HUD_FILL_SLOT, 142, 126, 64);
    draw_tile(context, x, y + 15, width, 1, HUD_FILL_SLOT, 142, 126, 64);
    draw_tile(context, x, y, 1, 16, HUD_FILL_SLOT, 142, 126, 64);
    draw_tile(context, x + width - 1, y, 1, 16, HUD_FILL_SLOT, 142, 126, 64);
    draw_text(context, x + 10, y + 4, HUD_TEXT_SLOT, prompt);
}

/* ------------------------------------------------------------------------ */
/* Overworld HUD                                                            */
/* ------------------------------------------------------------------------ */

/* Allocates a HUD primitive in slot 0, which draws last (on top of the slot 1
 * map fill).  allocate_primitive() clamps 0 -> 1, so map icons and the player
 * marker must bypass that clamp or the biome rows would paint over them. */
static void *allocate_overlay_primitive(RenderContext *context, size_t size) {
    void *primitive = allocate_packet(context, size);
    if (primitive != NULL) {
        addPrim(context->buffers[context->active].ot + HUD_TEXT_SLOT, primitive);
        ++profiler_prim_count;
    }
    return primitive;
}

static void draw_overlay_tile(
    RenderContext *context, int32_t x, int32_t y, int32_t w, int32_t h,
    int32_t r, int32_t g, int32_t b
) {
    TILE *tile = (TILE *)allocate_overlay_primitive(context, sizeof(TILE));
    if (tile == NULL) {
        return;
    }
    setTile(tile);
    setXY0(tile, x, y);
    setWH(tile, w, h);
    setRGB0(tile, r, g, b);
}

/* Axis-aligned icon quad from the overworld icons atlas; used by the map
 * overlay only. */
static void draw_icon(
    int32_t x, int32_t y, int32_t w, int32_t h, int32_t icon
) {
    RenderContext *context = &renderer;
    POLY_FT4 *polygon = (POLY_FT4 *)allocate_overlay_primitive(
        context, sizeof(POLY_FT4)
    );
    int32_t u0 = ALD_OVERWORLD_ICONS_CELL_U(icon);
    int32_t v0 = ALD_OVERWORLD_ICONS_CELL_V(ALD_OVERWORLD_ICONS_ROW_ICON);
    int32_t u1 = u0 + ALD_OVERWORLD_ICONS_CELL_W - 1;
    int32_t v1 = v0 + ALD_OVERWORLD_ICONS_CELL_H - 1;

    if (polygon == NULL) {
        return;
    }
    setPolyFT4(polygon);
    setRGB0(polygon, 128, 128, 128);
    setXY4(polygon, x, y, x + w - 1, y, x, y + h - 1, x + w - 1, y + h - 1);
    setUV4(polygon, u0, v0, u1, v0, u0, v1, u1, v1);
    polygon->tpage = icons_tpage;
    polygon->clut = icons_clut;
}

/* Atlas percentages are 0..100; 100 would print as "00" through a 2-digit
 * formatter, so emit three digits only for the far map edge. */
static char *format_atlas_coord(char *out, int32_t value) {
    if (value >= 100) {
        *out++ = '1';
        *out++ = '0';
        *out++ = '0';
    } else {
        if (value < 0) {
            value = 0;
        }
        *out++ = (char)('0' + value / 10);
        *out++ = (char)('0' + value % 10);
    }
    return out;
}

/* Region names arrive in mixed case from the canonical data; the debug font
 * is happier with capitals, and the map overlay wants them terse. */
static void ow_region_upper(char *out, size_t size, const char *region) {
    size_t k = 0;

    while (region[k] != '\0' && k + 1 < size) {
        char c = region[k];
        if (c >= 'a' && c <= 'z') {
            c = (char)(c - 32);
        }
        out[k] = c;
        ++k;
    }
    out[k] = '\0';
}

static const char *ow_compass8[8] = {
    "S", "SE", "E", "NE", "N", "NW", "W", "SW"
};

/* Top-right compass readout: camera heading, player atlas coordinates and
 * the region the nearest canonical settlement belongs to. */
static void render_overworld_compass(const AldGame *game) {
    RenderContext *context = &renderer;
    char line[20];
    char upper[32];
    const char *dir;
    char *cursor = line;
    int32_t atlas_x = 50;
    int32_t atlas_y = 50;
    int32_t sector;

    overworld_atlas_of(
        game->player.position.x, game->player.position.z, &atlas_x, &atlas_y);
    sector = (ald_angle_wrap(game->camera_yaw) + 256) >> 9;
    dir = ow_compass8[sector & 7];
    while (*dir != '\0') {
        *cursor++ = *dir++;
    }
    *cursor++ = ' ';
    cursor = format_atlas_coord(cursor, atlas_x);
    *cursor++ = ',';
    cursor = format_atlas_coord(cursor, atlas_y);
    *cursor = '\0';
    draw_text(context, ALD_SCREEN_W - text_width(line) - 6, 6,
        HUD_TEXT_SLOT, line);

    ow_region_upper(upper, sizeof(upper),
        overworld_region_near(game->player.position.x,
                              game->player.position.z));
    draw_text(context, ALD_SCREEN_W - text_width(upper) - 6, 16,
        HUD_TEXT_SLOT, upper);
}

/* Minimap colours per AldOverworldBiome, matched to the gothic terrain atlas. */
static const uint8_t ow_map_color[ALD_OW_BIOME_ASH_BONE + 1][3] = {
    { 66, 78, 52 },     /* GRASS */
    { 40, 52, 38 },     /* FOREST */
    { 22, 36, 52 },     /* WATER_DEEP */
    { 36, 56, 74 },     /* WATER_SHALLOW */
    { 78, 96, 108 },    /* WATER_FOAM */
    { 92, 88, 74 },     /* SHORE */
    { 86, 82, 74 },     /* ROAD */
    { 74, 70, 64 },     /* ROAD_WORN */
    { 72, 78, 58 },     /* ROAD_MOSS */
    { 64, 70, 52 },     /* ROAD_MOSS_WORN */
    { 76, 74, 70 },     /* ROCK */
    { 130, 132, 126 },  /* ROCK_SNOW */
    { 84, 80, 74 },     /* ASH */
    { 118, 114, 104 }   /* ASH_BONE */
};

/* START map overlay: the whole realm on one screen.  The biome grid is
 * painted as run-length rows of solid tiles (a few hundred small TILE
 * packets), the canonical settlements and ruins are plotted from the
 * generated world atlas tables, and the knight's position is a blinking
 * gold diamond. */
static void render_map_overlay(const AldGame *game) {
    RenderContext *context = &renderer;
    const AldOverworldMarker *markers = overworld_markers();
    const uint8_t *biome = overworld_tile_biome();
    int32_t map_x = 88;
    int32_t map_y = 40;
    int32_t map_px = ALD_OW_TILE_N * 4;      /* 128x128 */
    int32_t atlas_x = 50;
    int32_t atlas_y = 50;
    int32_t row;
    int32_t col;
    int32_t i;
    char line[20];
    char upper[32];

    draw_tile(context, 8, 12, 304, 216, HUD_BACK_SLOT, 11, 12, 20);
    draw_tile(context, 8, 12, 304, 2, HUD_FILL_SLOT, 142, 126, 64);
    draw_tile(context, 8, 226, 304, 2, HUD_FILL_SLOT, 142, 126, 64);
    draw_tile(context, 8, 12, 2, 216, HUD_FILL_SLOT, 142, 126, 64);
    draw_tile(context, 310, 12, 2, 216, HUD_FILL_SLOT, 142, 126, 64);

    draw_text(context, text_center_x("THE REALM OF ALDERICH"), 17,
        HUD_TEXT_SLOT, "THE REALM OF ALDERICH");

    for (row = 0; row < ALD_OW_TILE_N; ++row) {
        col = 0;
        while (col < ALD_OW_TILE_N) {
            int32_t value = biome[row * ALD_OW_TILE_N + col];
            int32_t start = col;
            while (col < ALD_OW_TILE_N &&
                   biome[row * ALD_OW_TILE_N + col] == value) {
                ++col;
            }
            draw_tile(context, map_x + start * 4, map_y + row * 4,
                (col - start) * 4, 4, HUD_FILL_SLOT,
                ow_map_color[value][0], ow_map_color[value][1],
                ow_map_color[value][2]);
        }
    }

    /* Cardinal letters inside the map edges. */
    draw_text(context, map_x + map_px / 2 - 4, map_y + 2,
        HUD_TEXT_SLOT, "N");
    draw_text(context, map_x + map_px / 2 - 4, map_y + map_px - 10,
        HUD_TEXT_SLOT, "S");
    draw_text(context, map_x + 2, map_y + map_px / 2 - 4,
        HUD_TEXT_SLOT, "W");
    draw_text(context, map_x + map_px - 10, map_y + map_px / 2 - 4,
        HUD_TEXT_SLOT, "E");

    /* Settlement and ruin icons, straight from the canonical tables. */
    for (i = 0; i < ALD_OW_MARKER_COUNT; ++i) {
        int32_t px = map_x + (markers[i].atlas_x * map_px) / 100;
        int32_t py = map_y + (markers[i].atlas_y * map_px) / 100;
        draw_icon(px - 5, py - 5, 11, 11, markers[i].icon);
    }
    /* Gold frames mark the four interactive gates (including the Gullhaven
     * berth, which has no settlement marker of its own). */
    for (i = 0; i < portal_count(); ++i) {
        const AldPortal *portal = portal_at_index(i);
        int32_t px;
        int32_t py;
        int32_t gold;
        if (portal == NULL) {
            continue;
        }
        px = map_x + (portal->atlas_x * map_px) / 100;
        py = map_y + (portal->atlas_y * map_px) / 100;
        gold = ((game->frame >> 3) & 1) ? 226 : 142;
        draw_overlay_tile(context, px - 7, py - 7, 15, 1, gold, 130, 48);
        draw_overlay_tile(context, px - 7, py + 7, 15, 1, gold, 130, 48);
        draw_overlay_tile(context, px - 7, py - 7, 1, 15, gold, 130, 48);
        draw_overlay_tile(context, px + 7, py - 7, 1, 15, gold, 130, 48);
    }

    /* The knight: a blinking gold diamond with a dark rim. */
    overworld_atlas_of(game->player.position.x, game->player.position.z,
        &atlas_x, &atlas_y);
    {
        int32_t px = map_x + (atlas_x * map_px) / 100;
        int32_t py = map_y + (atlas_y * map_px) / 100;
        draw_overlay_tile(context, px - 3, py - 3, 7, 7, 26, 24, 18);
        draw_overlay_tile(context, px - 2, py - 2, 5, 5, 226, 178, 60);
        if ((game->frame >> 3) & 1) {
            draw_overlay_tile(context, px - 1, py - 1, 3, 3,
                255, 240, 190);
        }
    }

    {
        char *cursor = line;
        *cursor++ = 'X';
        *cursor++ = ':';
        cursor = format_atlas_coord(cursor, atlas_x);
        *cursor++ = ' ';
        *cursor++ = 'Y';
        *cursor++ = ':';
        cursor = format_atlas_coord(cursor, atlas_y);
        *cursor = '\0';
    }
    draw_text(context, text_center_x(line), 174, HUD_TEXT_SLOT, line);

    ow_region_upper(upper, sizeof(upper),
        overworld_region_near(game->player.position.x,
                              game->player.position.z));
    draw_text(context, text_center_x(upper), 186, HUD_TEXT_SLOT, upper);

    /* Legend: holds, towns, ruins. */
    {
        int32_t lx = 58;
        draw_icon(lx, 199, 11, 11, ALD_OW_ICON_TOWER);
        draw_text(context, lx + 15, 201, HUD_TEXT_SLOT, "HOLDS");
        draw_icon(lx + 66, 199, 11, 11, ALD_OW_ICON_VILLAGE);
        draw_text(context, lx + 81, 201, HUD_TEXT_SLOT, "TOWNS");
        draw_icon(lx + 132, 199, 11, 11, ALD_OW_ICON_RUIN);
        draw_text(context, lx + 147, 201, HUD_TEXT_SLOT, "RUINS");
    }

    draw_text(context, text_center_x("GOLD: GATES  START: CLOSE MAP"), 215,
        HUD_TEXT_SLOT, "GOLD: GATES  START: CLOSE MAP");
}

static void render_overworld_hud(const AldGame *game) {
    RenderContext *context = &renderer;
    int32_t banner_show = 0;

    /* Souls-style vitals, same layout as the courtyard. */
    draw_bar(context, 16, 7, 118, 7,
        game->player.health, game->player.max_health, 190, 28, 28);
    draw_bar(context, 16, 16, 118, 4,
        game->player.stamina, game->player.max_stamina, 80, 180, 70);
    draw_ui_art(0, 3, 16, 21,
        ALD_UI_CAP_SEAL_LEFT_U, ALD_UI_CAP_SEAL_LEFT_V,
        ALD_UI_CAP_SEAL_LEFT_W, ALD_UI_CAP_SEAL_LEFT_H, 0);
    draw_ui_art(135, 3, 16, 21,
        ALD_UI_CAP_SEAL_RIGHT_U, ALD_UI_CAP_SEAL_RIGHT_V,
        ALD_UI_CAP_SEAL_RIGHT_W, ALD_UI_CAP_SEAL_RIGHT_H, 0);

    /* Zone banner on entering the realm, same dither fade as the arena. */
    if (game->frame < BANNER_SOLID_FRAMES) {
        banner_show = 1;
    } else if (game->frame < BANNER_FADE_END) {
        int32_t level = (int32_t)(BANNER_FADE_END - game->frame) / 20;
        banner_show = (int32_t)((game->frame >> 2) & 3) < level;
    }
    if (banner_show) {
        draw_text(context, text_center_x("THE REALM OF ALDERICH"), 40,
            HUD_TEXT_SLOT, "THE REALM OF ALDERICH");
    }

    render_overworld_compass(game);
    render_profiler_hud(context);

    if (game->map_open) {
        render_map_overlay(game);
    } else if (game->transition == 0) {
        if (game->portal_index >= 0) {
            const AldPortal *portal = portal_at_index(game->portal_index);
            if (portal != NULL) {
                char prompt[40];
                strcpy(prompt, "CROSS: ENTER ");
                strcat(prompt, portal->name);
                draw_prompt_panel(prompt);
            }
        } else if (!banner_show) {
            draw_text(context,
                text_center_x("START: MAP  CROSS: ENTER GATES"), 222,
                HUD_TEXT_SLOT, "START: MAP  CROSS: ENTER GATES");
        }
    }
}

static void render_hud(const RenderView *view, const AldGame *game) {
    if (game->zone == ALD_ZONE_OVERWORLD) {
        render_overworld_hud(game);
        return;
    }

    RenderContext *context = &renderer;
    const AldPlayer *player = &game->player;
    const AldEnemy *enemy = &game->enemy;
    int32_t in_combat;

    /* Souls-style vitals, top-left: HP (red) over stamina (green), capped by
     * the two twin-tower seals at their authored 29x38 aspect (14x18). */
    draw_bar(context, 16, 7, 118, 7,
        player->health, player->max_health, 190, 28, 28);
    draw_bar(context, 16, 16, 118, 4,
        player->stamina, player->max_stamina, 80, 180, 70);
    draw_ui_art(0, 3, 16, 21,
        ALD_UI_CAP_SEAL_LEFT_U, ALD_UI_CAP_SEAL_LEFT_V,
        ALD_UI_CAP_SEAL_LEFT_W, ALD_UI_CAP_SEAL_LEFT_H, 0);
    draw_ui_art(135, 3, 16, 21,
        ALD_UI_CAP_SEAL_RIGHT_U, ALD_UI_CAP_SEAL_RIGHT_V,
        ALD_UI_CAP_SEAL_RIGHT_W, ALD_UI_CAP_SEAL_RIGHT_H, 0);

    /* Foe health, bottom-centre, only while locked on or in combat. */
    in_combat = game->lock_on ||
        enemy->state == ALD_ACTOR_WINDUP ||
        enemy->state == ALD_ACTOR_HURT ||
        enemy->state == ALD_ACTOR_RECOVER ||
        player->state == ALD_ACTOR_ATTACK;
    if (in_combat && enemy->state != ALD_ACTOR_DEAD &&
        player->state != ALD_ACTOR_DEAD) {
        draw_text(context, text_center_x(monster_label), 184, HUD_TEXT_SLOT,
            monster_label);
        draw_bar(context, 78, 196, 164, 7,
            enemy->health, enemy->max_health, 170, 40, 40);
        draw_ui_art(102, 207, 116, 28,
            ALD_UI_FLOURISH_U, ALD_UI_FLOURISH_V,
            ALD_UI_FLOURISH_W, ALD_UI_FLOURISH_H, 0);
    }

    /* Area banner: fully visible for two seconds, then dithered out over the
     * following second.  The debug font cannot alpha-blend, so the fade is a
     * step-down in how often the text is drawn. */
    {
        uint32_t frame = game->frame;
        int32_t show = 0;
        if (frame < BANNER_SOLID_FRAMES) {
            show = 1;
        } else if (frame < BANNER_FADE_END) {
            int32_t level = (int32_t)(BANNER_FADE_END - frame) / 20;
            show = (int32_t)((frame >> 2) & 3) < level;
        }
        if (show) {
            draw_text(context, text_center_x(area_banner), 40, HUD_TEXT_SLOT,
                area_banner);
        }
    }

    render_status_cue(view, game);
    render_profiler_hud(context);

    if (enemy->state == ALD_ACTOR_DEAD &&
        ALD_ENEMY_RESPAWN - enemy->state_time < VANQUISHED_FRAMES) {
        draw_text(context, text_center_x("FOE VANQUISHED"), 96, HUD_TEXT_SLOT,
            "FOE VANQUISHED");
    }
    if (player->state == ALD_ACTOR_DEAD) {
        draw_text(context, text_center_x("YOU DIED"), 110, HUD_TEXT_SLOT,
            "YOU DIED");
    }
    if (game->transition == 0) {
        if (game->exit_prompt) {
            draw_prompt_panel("CROSS: RETURN TO REALM");
        } else {
            draw_text(context,
                text_center_x("START: RETURN TO REALM"), 222,
                HUD_TEXT_SLOT, "START: RETURN TO REALM");
        }
    }
}

/* ------------------------------------------------------------------------ */
/* Frame flow                                                               */
/* ------------------------------------------------------------------------ */

/* The CPU builds this frame's ordering table while the GPU is still drawing
 * the previous one; only here do we wait, then swap on the vertical blank.
 *
 * Profiler: Root Counter 1 (HBlank) was reset at the top of the frame by
 * render_frame_begin(), so sampling it here -- after game_update() and all
 * of render_draw() built this frame's OT, before any sync wait -- gives the
 * exact CPU scanlines this frame cost.  The latched values are what the HUD
 * draws next frame.  DrawSync(0) is only paid when the previous flip's GPU
 * DMA/drawing is really still active: DrawSync(1) reports the queued draw
 * ops without waiting and IsIdleGPU reports the GPU drawing flag, so when
 * both say idle the blocking sync is skipped entirely. */
static void flip_buffers(void) {
    RenderBuffer *draw_buffer = &renderer.buffers[renderer.active];
    RenderBuffer *display_buffer = &renderer.buffers[renderer.active ^ 1];

    profiler_scanlines_shown = GetRCnt(RCntCNT1);
    profiler_prims_shown = profiler_prim_count;

    if (gpu_dma_active &&
        (DrawSync(1) != 0 || IsIdleGPU(1) != 0)) {
        DrawSync(0);
    }
    gpu_dma_active = 0;

    VSync(0);
    PutDispEnv(&display_buffer->disp);
    DrawOTagEnv(&draw_buffer->ot[OT_LENGTH - 1], &draw_buffer->draw);
    gpu_dma_active = 1;

    renderer.active ^= 1;
    renderer.next_packet = (uint8_t *)renderer.buffers[renderer.active].packets;
    ClearOTagR(renderer.buffers[renderer.active].ot, OT_LENGTH);
    SetDispMask(1);

    /* Restart the measurement for the next frame right after VSync (the
     * frame loop also calls render_frame_begin() at the top). */
    ResetRCnt(RCntCNT1);
    StartRCnt(RCntCNT1);
    profiler_prim_count = 0;
}

/* Resets the scanline profiler at the top of the frame, before input poll,
 * game_update() and render_draw() run, so GetRCnt(RCntCNT1) at flip time is
 * exactly the CPU cost of the frame in scanlines (262 = one NTSC frame). */
void render_frame_begin(void) {
    ResetRCnt(RCntCNT1);
    StartRCnt(RCntCNT1);
    profiler_prim_count = 0;
}

/* SELECT edge toggles the on-screen profiler readout. */
void render_profiler_poll(uint16_t pressed_bits) {
    if (pressed_bits & PAD_SELECT) {
        profiler_visible = !profiler_visible;
    }
}

void render_profiler_toggle(void) {
    profiler_visible = !profiler_visible;
}

int32_t render_profiler_scanlines(void) {
    return profiler_scanlines_shown;
}

int32_t render_profiler_prims(void) {
    return profiler_prims_shown;
}

/* Selects the zone banner, monster label and Grey Wind mist colour for the
 * active place (a canonical gate, a road encounter, or the realm itself). */
/* Per-region Grey Wind palette and fog density, tuned from the testbuild's
 * OW_REGION_FOG: open Crownlands haze, cold sea mist, claustrophobic
 * Thornwood, smoky Ashen Marches and the choking Mournlands. */
typedef struct {
    const char *name;
    int32_t mist[3];
    int32_t gain;               /* 1.12 fog ramp multiplier */
    int32_t cull;               /* chunk cull distance, world units */
} OwRegionFog;

static const OwRegionFog OW_REGION_FOG[] = {
    { "Crownlands",      { 30, 37, 51 }, 256, 2400 },
    { "Stormreach",      { 31, 47, 64 }, 320, 2100 },
    { "Ashen Marches",   { 44, 36, 40 }, 340, 2000 },
    { "Thornwood",       { 23, 40, 35 }, 480, 1600 },
    { "Lake Mirrormere", { 31, 51, 64 }, 380, 1900 },
    { "Mournlands",      { 40, 39, 51 }, 640, 1300 }
};
#define OW_REGION_FOG_COUNT (int32_t)(sizeof(OW_REGION_FOG) / sizeof(OW_REGION_FOG[0]))

static void update_zone_labels(const AldGame *game) {
    const char *banner = NULL;
    const char *monster = NULL;
    const int32_t *mist = NULL;

    if (game->zone == ALD_ZONE_LOCAL && game->encounter_index >= 0) {
        const AldEncounter *encounter =
            encounter_at_index(game->encounter_index);
        if (encounter != NULL) {
            banner = encounter->banner;
            monster = encounter->name;
            mist = encounter->mist;
        }
    } else if (game->zone == ALD_ZONE_LOCAL) {
        const AldPortal *portal = portal_at_index(game->local_zone);
        if (portal == NULL) {
            portal = portal_at_index(0);
        }
        if (portal != NULL) {
            banner = portal->banner;
            monster = portal->enemy_name;
            mist = portal->mist;
        }
    }
    if (banner == NULL) {
        banner = "THE REALM OF ALDERICH";
    }
    if (monster == NULL) {
        monster = alderich_lore_monster_name_or("hollow-dummy", "HOLLOW SENTINEL");
    }
    monster_label = monster;
    strncpy(area_banner, banner, sizeof(area_banner) - 1);
    area_banner[sizeof(area_banner) - 1] = '\0';

    mist_r = mist != NULL ? mist[0] : MIST_R;
    mist_g = mist != NULL ? mist[1] : MIST_G;
    mist_b = mist != NULL ? mist[2] : MIST_B;
    fog_gain = 256;
    fog_cull_far = 2400;
    if (game->zone == ALD_ZONE_OVERWORLD) {
        const char *region = overworld_region_near(
            game->player.position.x, game->player.position.z);
        if (region != NULL) {
            int32_t r;
            for (r = 0; r < OW_REGION_FOG_COUNT; ++r) {
                if (strncmp(region, OW_REGION_FOG[r].name,
                        (size_t)strlen(OW_REGION_FOG[r].name)) == 0) {
                    mist_r = OW_REGION_FOG[r].mist[0];
                    mist_g = OW_REGION_FOG[r].mist[1];
                    mist_b = OW_REGION_FOG[r].mist[2];
                    fog_gain = OW_REGION_FOG[r].gain;
                    fog_cull_far = OW_REGION_FOG[r].cull;
                    break;
                }
            }
        }
    }
    setRGB0(&renderer.buffers[renderer.active].draw,
        (uint8_t)mist_r, (uint8_t)mist_g, (uint8_t)mist_b);
}

/* Full-screen dithered curtain for seamless zone changes: each extra
 * semi-transparent TILE in slot 1 darkens the world by half while leaving the
 * slot 0 profiler/HUD text readable throughout the fade. */
static void draw_fade_veil(const AldGame *game) {
    RenderContext *context = &renderer;
    int32_t layers;
    int32_t i;

    if (game->transition == 0) {
        return;
    }
    layers = (game->transition == 1 ?
        ALD_TRANSITION_FRAMES - game->transition_time :
        game->transition_time) >> 2;
    for (i = 0; i < layers; ++i) {
        TILE *tile = (TILE *)allocate_primitive(
            context, HUD_FILL_SLOT, sizeof(TILE)
        );
        if (tile == NULL) {
            break;
        }
        setTile(tile);
        setSemiTrans(tile, 1);
        setXY0(tile, 0, 0);
        setWH(tile, ALD_SCREEN_W, ALD_SCREEN_H);
        setRGB0(tile, 6, 7, 11);
    }
}

void render_init(void) {
    int32_t i;
    ResetGraph(0);
    SetVideoMode(MODE_NTSC);

    for (i = 0; i < 2; ++i) {
        int32_t y = i * ALD_SCREEN_H;
        SetDefDrawEnv(&renderer.buffers[i].draw, 0, y, ALD_SCREEN_W, ALD_SCREEN_H);
        SetDefDispEnv(&renderer.buffers[i].disp, 0, y, ALD_SCREEN_W, ALD_SCREEN_H);
        setRGB0(&renderer.buffers[i].draw, MIST_R, MIST_G, MIST_B);
        renderer.buffers[i].draw.isbg = 1;
        renderer.buffers[i].draw.dtd = 1;
        ClearOTagR(renderer.buffers[i].ot, OT_LENGTH);
    }
    renderer.active = 0;
    renderer.next_packet = (uint8_t *)renderer.buffers[0].packets;

    memset(&identity_matrix, 0, sizeof(identity_matrix));
    identity_matrix.m[0][0] = ONE;
    identity_matrix.m[1][1] = ONE;
    identity_matrix.m[2][2] = ONE;

    InitGeom();
    gte_SetGeomOffset(ALD_SCREEN_W / 2, ALD_SCREEN_H / 2);
    /* Focal length 240 gives roughly a 67 x 53 degree view, which suits the
     * low third-person camera. */
    gte_SetGeomScreen(PROJECTION_DISTANCE);
    FntLoad(960, 0);
    upload_textures();
    build_floor_grid();
    build_static_courtyard();
    overworld_bake();
    build_overworld();
    build_overworld_props();

    /* HBlank scanline profiler: Root Counter 1 counts scanlines, target
     * 0xFFFF (never reached: it is reset every frame), IRQ mode.  Started
     * here and reset by render_frame_begin() at the top of every frame. */
    SetRCnt(RCntCNT1, 0xFFFF, RCntMdINTR);
    StartRCnt(RCntCNT1);
    ResetRCnt(RCntCNT1);
    profiler_visible = 1;
    profiler_prim_count = 0;
    profiler_scanlines_shown = 0;
    profiler_prims_shown = 0;
    gpu_dma_active = 0;

    strcpy(area_banner, "THE REALM OF ALDERICH");
    /* The lore names the encounter; fall back if the data lacks the entry. */
    monster_label = alderich_lore_monster_name_or("hollow-dummy", "HOLLOW SENTINEL");

    PutDrawEnv(&renderer.buffers[0].draw);
    SetDispMask(1);
}

void render_draw(const AldGame *game) {
    RenderView view;
    update_zone_labels(game);
    make_view(&view, &game->camera_eye, &game->camera_target);
    if (game->zone == ALD_ZONE_OVERWORLD) {
        draw_overworld(&view, game);
        draw_shadow(&view, &game->player.position, 30);
        draw_player(&view, game);
        render_hud(&view, game);
        draw_fade_veil(game);
        flip_buffers();
        return;
    }
    draw_courtyard(&view, game);
    draw_shadow(&view, &game->player.position, 34);
    if (game->enemy.state != ALD_ACTOR_DEAD) {
        draw_shadow(&view, &game->enemy.position, 44);
    }
    draw_player(&view, game);
    draw_enemy(&view, game);
    if (game->hitstop > 0) {
        draw_hit_spark(&view, game);
    }
    render_hud(&view, game);
    draw_fade_veil(game);
    flip_buffers();
}
