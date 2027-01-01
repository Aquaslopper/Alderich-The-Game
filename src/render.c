#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <psxgpu.h>
#include <psxgte.h>
#include <inline_c.h>
#include "render.h"
#include "lore.h"

#define OT_LENGTH 2048
#define PACKET_WORDS 32768
#define PACKET_BYTES (PACKET_WORDS * 4)
#define NEAR_CLIP 40
#define FOG_NEAR 650
#define FOG_FAR 2600
#define ATTACK_FRAMES 24
#define ROLL_FRAMES 24
#define WINDUP_FRAMES 36
#define MAX_VERTS 16
#define MAX_CLIP 8

/* Depth biases (in GTE depth units).  Larger values are drawn earlier, so a
 * positive bias puts a primitive underneath the things that share its depth. */
#define BIAS_NONE 0
#define BIAS_SHADOW 16
#define BIAS_FLOOR 160

#define TEX_SIZE 64
#define TEX_VRAM_Y 256
#define TILE_COUNT 10
#define TILE_SIZE 108
#define TILE_HALF 54
#define ARENA_EDGE 540

#define BANNER_SOLID_FRAMES 120
#define BANNER_FADE_END 180

/* Materials.  MAT_NONE draws flat-shaded polygons with absolute RGB; every
 * other material draws POLY_FT3/POLY_FT4-style textured polygons where the
 * RGB values are modulation tints (128 = unchanged texel). */
enum {
    MAT_NONE = -1,
    MAT_COBBLE = 0,
    MAT_ASHLAR,
    MAT_IRON,
    MAT_CLOTH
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
} AldMaterial;

typedef struct {
    VECTOR p;
    int32_t u;
    int32_t v;
} ClipVertex;

/* World-to-camera transform: rows are the camera axes, eye is the origin. */
typedef struct {
    int32_t axis[3][3];
    VECTOR eye;
} RenderView;

static RenderContext renderer;

/* Three 64x64 16-bit textures live in VRAM below the framebuffers.  The
 * hammered-iron and worn-cloth material shares one page: iron uses the left
 * half of the texture and cloth the right half. */
static const int32_t texture_vram_x[3] = { 320, 384, 448 };
static uint16_t texture_tpage[3];
static uint32_t texture_words[(TEX_SIZE * TEX_SIZE) / 2];

static const AldMaterial materials[4] = {
    { 0, 0, 63 },   /* MAT_COBBLE: weathered flagstone */
    { 1, 0, 63 },   /* MAT_ASHLAR: dark ashlar brick */
    { 2, 0, 31 },   /* MAT_IRON: hammered iron */
    { 2, 32, 31 }   /* MAT_CLOTH: worn cloth */
};

static const int32_t corner_u[4] = { 0, 63, 63, 0 };
static const int32_t corner_v[4] = { 0, 0, 63, 63 };

/* Box faces list vertices so that the front side is the one facing the
 * viewer (GTE nclip > 0).  Winding is checked against the box vertex layout
 * in draw_box: 0-3 at z = -h, 4-7 at z = +h, bottom (y = +h) is 3,2,6,7. */
static const AldFace box_faces[6] = {
    { 0, 1, 2, 3, 4, 150 },     /* -Z */
    { 4, 7, 6, 5, 4, 190 },     /* +Z */
    { 0, 3, 7, 4, 4, 135 },     /* -X */
    { 1, 5, 6, 2, 4, 175 },     /* +X */
    { 0, 4, 5, 1, 4, 235 },     /* -Y: top */
    { 3, 2, 6, 7, 4, 85 }       /* +Y: underside */
};

static const AldFace quad_face = { 0, 1, 2, 3, 4, 255 };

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
    int32_t z, int32_t r, int32_t g, int32_t b
) {
    TILE *tile;
    if (w <= 0 || h <= 0) {
        return;
    }
    tile = (TILE *)allocate_primitive(context, z, sizeof(TILE));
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
}

static int32_t text_center_x(const char *text) {
    return ALD_SCREEN_W / 2 - ((int32_t)strlen(text) * 8) / 2;
}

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
    draw_tile(context, x, y, width, height, 1, 20, 22, 28);
    if (filled > 0) {
        draw_tile(context, x, y, filled, height, 0, r, g, b);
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

static void upload_textures(void) {
    int32_t i;
    for (i = 0; i < 3; ++i) {
        RECT rect;
        build_texture(i);
        texture_tpage[i] = getTPage(2, 0, texture_vram_x[i], TEX_VRAM_Y);
        setRECT(&rect, texture_vram_x[i], TEX_VRAM_Y, TEX_SIZE, TEX_SIZE);
        LoadImage(&rect, texture_words);
        DrawSync(0);
    }
}

/* ------------------------------------------------------------------------ */
/* Camera and transforms                                                    */
/* ------------------------------------------------------------------------ */

static void cross_vector(const VECTOR *a, const VECTOR *b, VECTOR *out) {
    out->vx = ((a->vy * b->vz) - (a->vz * b->vy)) >> 12;
    out->vy = ((a->vz * b->vx) - (a->vx * b->vz)) >> 12;
    out->vz = ((a->vx * b->vy) - (a->vy * b->vx)) >> 12;
}

/* Right-handed look-at in PS1 screen convention: camera +X is world +X
 * (right), camera +Y is world +Y (down, so world -Y is up), camera +Z is the
 * forward direction.  Rows are the camera axes, so the rotation is proper
 * (no mirroring).  Down is never parallel to forward because the camera sits
 * at a fixed horizontal distance from the player. */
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

    forward.vx = at->x - eye->x;
    forward.vy = at->y - eye->y;
    forward.vz = at->z - eye->z;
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

    view->axis[0][0] = x_axis.vx;
    view->axis[0][1] = x_axis.vy;
    view->axis[0][2] = x_axis.vz;
    view->axis[1][0] = y_axis.vx;
    view->axis[1][1] = y_axis.vy;
    view->axis[1][2] = y_axis.vz;
    view->axis[2][0] = z_axis.vx;
    view->axis[2][1] = z_axis.vy;
    view->axis[2][2] = z_axis.vz;
    view->eye.vx = eye->x;
    view->eye.vy = eye->y;
    view->eye.vz = eye->z;
}

static void object_to_world(
    const MATRIX *rotation, const VECTOR *position,
    const SVECTOR *point, VECTOR *out
) {
    out->vx = ((rotation->m[0][0] * point->vx + rotation->m[0][1] * point->vy +
                rotation->m[0][2] * point->vz) >> 12) + position->vx;
    out->vy = ((rotation->m[1][0] * point->vx + rotation->m[1][1] * point->vy +
                rotation->m[1][2] * point->vz) >> 12) + position->vy;
    out->vz = ((rotation->m[2][0] * point->vx + rotation->m[2][1] * point->vy +
                rotation->m[2][2] * point->vz) >> 12) + position->vz;
}

static void world_to_view(const RenderView *view, const VECTOR *world, VECTOR *camera) {
    int32_t dx = world->vx - view->eye.vx;
    int32_t dy = world->vy - view->eye.vy;
    int32_t dz = world->vz - view->eye.vz;
    camera->vx = (view->axis[0][0] * dx + view->axis[0][1] * dy + view->axis[0][2] * dz) >> 12;
    camera->vy = (view->axis[1][0] * dx + view->axis[1][1] * dy + view->axis[1][2] * dz) >> 12;
    camera->vz = (view->axis[2][0] * dx + view->axis[2][1] * dy + view->axis[2][2] * dz) >> 12;
}

static int32_t outside_screen(const DVECTOR *points, int32_t count) {
    int32_t common = 15;
    int32_t i;
    for (i = 0; i < count; ++i) {
        int32_t code = 0;
        if (points[i].vx < 0) {
            code |= 1;
        } else if (points[i].vx >= ALD_SCREEN_W) {
            code |= 2;
        }
        if (points[i].vy < 0) {
            code |= 4;
        } else if (points[i].vy >= ALD_SCREEN_H) {
            code |= 8;
        }
        common &= code;
    }
    return common != 0;
}

static void fog_shade(
    int32_t distance, int32_t shade, int32_t emissive,
    int32_t base_r, int32_t base_g, int32_t base_b,
    uint8_t *out_r, uint8_t *out_g, uint8_t *out_b
) {
    int32_t fog = 0;
    int32_t r = (base_r * shade) / 256;
    int32_t g = (base_g * shade) / 256;
    int32_t b = (base_b * shade) / 256;

    if (distance > FOG_NEAR) {
        fog = ((distance - FOG_NEAR) * 256) / (FOG_FAR - FOG_NEAR);
        fog = ald_clamp(fog, 0, 220);
        if (emissive) {
            fog >>= 2;
        }
    }
    r += ((38 - r) * fog) / 256;
    g += ((42 - g) * fog) / 256;
    b += ((52 - b) * fog) / 256;
    *out_r = (uint8_t)ald_clamp(r, 0, 255);
    *out_g = (uint8_t)ald_clamp(g, 0, 255);
    *out_b = (uint8_t)ald_clamp(b, 0, 255);
}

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
/* Mesh drawing                                                             */
/* ------------------------------------------------------------------------ */

/* Transforms a mesh, clips each face against the near plane, and emits
 * culled, depth-sorted triangles.  Every triangle goes through the GTE:
 * RTPT projects it, NCLIP rejects back faces, and only front faces are
 * inserted into the ordering table. */
static void draw_mesh(
    const RenderView *view, const SVECTOR *vertices, int32_t vertex_count,
    const AldFace *faces, int32_t face_count,
    SVECTOR *rotation, const VECTOR *position,
    int32_t material, int32_t tint_r, int32_t tint_g, int32_t tint_b,
    int32_t emissive, int32_t bias
) {
    RenderContext *context = &renderer;
    MATRIX world;
    MATRIX identity;
    VECTOR camera[MAX_VERTS];
    AldMaterial mat = materials[0];
    int32_t i;
    int32_t f;

    if (material >= 0) {
        mat = materials[material];
    }

    RotMatrix(rotation, &world);
    for (i = 0; i < vertex_count; ++i) {
        VECTOR world_point;
        object_to_world(&world, position, &vertices[i], &world_point);
        world_to_view(view, &world_point, &camera[i]);
    }

    /* Projection only: the camera-space vertices are already final. */
    memset(&identity, 0, sizeof(identity));
    identity.m[0][0] = ONE;
    identity.m[1][1] = ONE;
    identity.m[2][2] = ONE;
    gte_SetRotMatrix(&identity);
    gte_SetTransMatrix(&identity);

    for (f = 0; f < face_count; ++f) {
        const AldFace *face = &faces[f];
        int32_t indices[4];
        int32_t count = face->sides == 3 ? 3 : 4;
        ClipVertex input[4];
        ClipVertex clipped[MAX_CLIP];
        SVECTOR projection[MAX_CLIP];
        int32_t clipped_count;
        int32_t j;

        indices[0] = face->v0;
        indices[1] = face->v1;
        indices[2] = face->v2;
        indices[3] = face->v3;
        for (j = 0; j < count; ++j) {
            input[j].p = camera[indices[j]];
            input[j].u = mat.uv_offset + (corner_u[j] * mat.uv_span) / 63;
            input[j].v = corner_v[j];
        }

        clipped_count = clip_near_polygon(input, count, clipped);
        if (clipped_count < 3) {
            continue;
        }
        for (j = 0; j < clipped_count; ++j) {
            projection[j].vx = (int16_t)ald_clamp(clipped[j].p.vx, -32767, 32767);
            projection[j].vy = (int16_t)ald_clamp(clipped[j].p.vy, -32767, 32767);
            projection[j].vz = (int16_t)ald_clamp(clipped[j].p.vz, -32767, 32767);
            projection[j].pad = 0;
        }

        /* Fan triangulation: convex polygons keep their winding. */
        for (j = 1; j + 1 < clipped_count; ++j) {
            DVECTOR points[3];
            int32_t depths[3];
            int32_t visible;
            int32_t depth;
            int32_t ot_index;
            uint8_t r;
            uint8_t g;
            uint8_t b;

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
            if (outside_screen(points, 3)) {
                continue;
            }

            depth = (depths[0] + depths[1] + depths[2]) / 3;
            ot_index = depth_to_ot(depth + bias);
            fog_shade(
                depth, face->shade, emissive,
                tint_r, tint_g, tint_b, &r, &g, &b
            );

            if (material >= 0) {
                POLY_FT3 *polygon = (POLY_FT3 *)allocate_primitive(
                    context, ot_index, sizeof(POLY_FT3)
                );
                if (polygon == NULL) {
                    return;
                }
                setPolyFT3(polygon);
                setRGB0(polygon, r, g, b);
                setXY3(
                    polygon,
                    points[0].vx, points[0].vy, points[1].vx, points[1].vy,
                    points[2].vx, points[2].vy
                );
                setUV3(
                    polygon,
                    clipped[0].u, clipped[0].v,
                    clipped[j].u, clipped[j].v,
                    clipped[j + 1].u, clipped[j + 1].v
                );
                polygon->tpage = texture_tpage[mat.texture];
                polygon->clut = 0;
            } else {
                POLY_F3 *polygon = (POLY_F3 *)allocate_primitive(
                    context, ot_index, sizeof(POLY_F3)
                );
                if (polygon == NULL) {
                    return;
                }
                setPolyF3(polygon);
                setRGB0(polygon, r, g, b);
                setXY3(
                    polygon,
                    points[0].vx, points[0].vy, points[1].vx, points[1].vy,
                    points[2].vx, points[2].vy
                );
            }
        }
    }
}

static void draw_box(
    const RenderView *view, int32_t x, int32_t y, int32_t z,
    int32_t yaw, int32_t pitch, int32_t roll,
    int32_t hx, int32_t hy, int32_t hz,
    int32_t material, int32_t r, int32_t g, int32_t b,
    int32_t emissive, int32_t bias
) {
    SVECTOR vertices[8];
    SVECTOR rotation;
    VECTOR position;
    int32_t i;

    vertices[0].vx = -hx; vertices[0].vy = -hy; vertices[0].vz = -hz;
    vertices[1].vx =  hx; vertices[1].vy = -hy; vertices[1].vz = -hz;
    vertices[2].vx =  hx; vertices[2].vy =  hy; vertices[2].vz = -hz;
    vertices[3].vx = -hx; vertices[3].vy =  hy; vertices[3].vz = -hz;
    vertices[4].vx = -hx; vertices[4].vy = -hy; vertices[4].vz =  hz;
    vertices[5].vx =  hx; vertices[5].vy = -hy; vertices[5].vz =  hz;
    vertices[6].vx =  hx; vertices[6].vy =  hy; vertices[6].vz =  hz;
    vertices[7].vx = -hx; vertices[7].vy =  hy; vertices[7].vz =  hz;
    for (i = 0; i < 8; ++i) {
        vertices[i].pad = 0;
    }

    rotation.vx = (int16_t)pitch;
    rotation.vy = (int16_t)ald_angle_wrap(yaw);
    rotation.vz = (int16_t)roll;
    rotation.pad = 0;
    position.vx = x;
    position.vy = y;
    position.vz = z;
    draw_mesh(
        view, vertices, 8, box_faces, 6, &rotation, &position,
        material, r, g, b, emissive, bias
    );
}

/* A flat, floor-aligned quad centred on (x, y, z) in the XZ plane. */
static void draw_floor_tile(
    const RenderView *view, int32_t x, int32_t y, int32_t z, int32_t half,
    int32_t shade_index, int32_t r, int32_t g, int32_t b
) {
    SVECTOR vertices[4];
    SVECTOR rotation = { 0, 0, 0, 0 };
    VECTOR position;
    AldFace face = quad_face;
    int32_t i;

    /* Order (-,-), (-,+), (+,+), (+,-) gives a face normal of +Y, the side
     * the camera sees from above. */
    vertices[0].vx = -half; vertices[0].vy = 0; vertices[0].vz = -half;
    vertices[1].vx = -half; vertices[1].vy = 0; vertices[1].vz =  half;
    vertices[2].vx =  half; vertices[2].vy = 0; vertices[2].vz =  half;
    vertices[3].vx =  half; vertices[3].vy = 0; vertices[3].vz = -half;
    for (i = 0; i < 4; ++i) {
        vertices[i].pad = 0;
    }
    face.shade = (uint8_t)shade_index;
    position.vx = x;
    position.vy = y;
    position.vz = z;
    draw_mesh(
        view, vertices, 4, &face, 1, &rotation, &position,
        MAT_COBBLE, r, g, b, 0, BIAS_FLOOR
    );
}

/* Dark circular blob shadow on the courtyard floor (y = -2 is just above the
 * floor, which sits at y = -1 and below). */
static void draw_shadow(const RenderView *view, const AldVec3 *center, int32_t radius) {
    static const int32_t ring_x[8] = { 4096, 2896, 0, -2896, -4096, -2896, 0, 2896 };
    static const int32_t ring_z[8] = { 0, -2896, -4096, -2896, 0, 2896, 4096, 2896 };
    SVECTOR vertices[9];
    AldFace faces[8];
    SVECTOR rotation = { 0, 0, 0, 0 };
    VECTOR position;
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
    position.vx = center->x;
    position.vy = 0;
    position.vz = center->z;
    draw_mesh(
        view, vertices, 9, faces, 8, &rotation, &position,
        MAT_NONE, 12, 12, 16, 0, BIAS_SHADOW
    );
}

static void draw_wall_segment(
    const RenderView *view, int32_t cx, int32_t cz, int32_t along_x
) {
    int32_t k;
    draw_box(
        view, cx, -60, cz, 0, 0, 0,
        along_x ? TILE_HALF : 20, 60, along_x ? 20 : TILE_HALF,
        MAT_ASHLAR, 118, 112, 116, 0, BIAS_NONE
    );
    /* Crenellations: two merlons per segment leave gaps between them. */
    for (k = -1; k <= 1; k += 2) {
        int32_t mx = cx + (along_x ? k * 27 : 0);
        int32_t mz = cz + (along_x ? 0 : k * 27);
        draw_box(
            view, mx, -132, mz, 0, 0, 0,
            along_x ? 14 : 20, 12, along_x ? 20 : 14,
            MAT_ASHLAR, 124, 118, 122, 0, BIAS_NONE
        );
    }
}

static void draw_courtyard(const RenderView *view, const AldGame *game) {
    int32_t i;
    int32_t j;
    int32_t flicker = 190 + (int32_t)((game->frame >> 3) & 31);

    /* Tiled courtyard: 10 x 10 flagstones, 108 units each, on y = -1. */
    for (i = 0; i < TILE_COUNT; ++i) {
        for (j = 0; j < TILE_COUNT; ++j) {
            int32_t x = -ARENA_EDGE + TILE_HALF + i * TILE_SIZE;
            int32_t z = -ARENA_EDGE + TILE_HALF + j * TILE_SIZE;
            int32_t tone = 118 + (((i * 5) + (j * 3)) & 7) * 2;
            int32_t shade = 214 + (((i * 7) ^ (j * 11)) & 31);
            draw_floor_tile(
                view, x, -1, z, TILE_HALF, shade, tone, tone, tone + 4
            );
        }
    }

    /* Perimeter battlements, built from 108-unit segments. */
    for (i = 0; i < TILE_COUNT; ++i) {
        int32_t c = -ARENA_EDGE + TILE_HALF + i * TILE_SIZE;
        draw_wall_segment(view, c, -ARENA_EDGE, 1);
        draw_wall_segment(view, c, ARENA_EDGE, 1);
        draw_wall_segment(view, -ARENA_EDGE, c, 0);
        draw_wall_segment(view, ARENA_EDGE, c, 0);
    }

    /* Corner pillars, plus broken pillars with fallen rubble. */
    draw_box(view, -ARENA_EDGE, -75, -ARENA_EDGE, 0, 0, 0, 26, 75, 26, MAT_ASHLAR, 118, 112, 116, 0, BIAS_NONE);
    draw_box(view,  ARENA_EDGE, -75, -ARENA_EDGE, 0, 0, 0, 26, 75, 26, MAT_ASHLAR, 118, 112, 116, 0, BIAS_NONE);
    draw_box(view, -ARENA_EDGE, -75,  ARENA_EDGE, 0, 0, 0, 26, 75, 26, MAT_ASHLAR, 118, 112, 116, 0, BIAS_NONE);
    draw_box(view,  ARENA_EDGE, -75,  ARENA_EDGE, 0, 0, 0, 26, 75, 26, MAT_ASHLAR, 118, 112, 116, 0, BIAS_NONE);

    draw_box(view, -250, -45, -400, 0, 0, 0, 20, 45, 20, MAT_ASHLAR, 116, 110, 114, 0, BIAS_NONE);
    draw_box(view, -215, -12, -390, 300, 0, 0, 18, 12, 14, MAT_ASHLAR, 110, 104, 108, 0, BIAS_NONE);
    draw_box(view,  360, -30,  380, 0, 0, 0, 20, 30, 20, MAT_ASHLAR, 116, 110, 114, 0, BIAS_NONE);
    draw_box(view,  330, -10,  372, 150, 0, 0, 16, 10, 14, MAT_ASHLAR, 110, 104, 108, 0, BIAS_NONE);

    /* Ruined archway behind the Far Lantern: two pillars, one surviving
     * lintel span, and a fallen block. */
    draw_box(view, 150, -80, 440, 0, 0, 0, 18, 80, 18, MAT_ASHLAR, 120, 112, 116, 0, BIAS_NONE);
    draw_box(view, 290, -80, 440, 0, 0, 0, 18, 80, 18, MAT_ASHLAR, 120, 112, 116, 0, BIAS_NONE);
    draw_box(view, 185, -165, 440, 0, 0, 0, 35, 12, 18, MAT_ASHLAR, 120, 112, 116, 0, BIAS_NONE);
    draw_box(view, 262, -14, 462, 200, 0, 0, 26, 14, 18, MAT_ASHLAR, 110, 104, 108, 0, BIAS_NONE);

    /* The Far Lantern: a post, a flickering emissive lamp and a cap. */
    draw_box(view, 220, -80, 300, 0, 0, 0, 8, 80, 8, MAT_IRON, 100, 96, 96, 0, BIAS_NONE);
    draw_box(view, 220, -170, 300, 0, 0, 0, 23, 28, 23, MAT_NONE, 255, flicker, 65, 1, BIAS_NONE);
    draw_box(view, 220, -202, 300, 0, 0, 0, 29, 7, 29, MAT_ASHLAR, 110, 104, 108, 0, BIAS_NONE);

    /* Warm amber halo: an inner ring of bright emissive motes and an outer
     * ring of dimmer ones that pulse with the flicker. */
    draw_box(view, 258, -170, 300, 0, 0, 0, 6, 6, 6, MAT_NONE, 255, flicker, 60, 1, BIAS_NONE);
    draw_box(view, 239, -170, 333, 0, 0, 0, 6, 6, 6, MAT_NONE, 255, flicker, 60, 1, BIAS_NONE);
    draw_box(view, 201, -170, 333, 0, 0, 0, 6, 6, 6, MAT_NONE, 255, flicker, 60, 1, BIAS_NONE);
    draw_box(view, 182, -170, 300, 0, 0, 0, 6, 6, 6, MAT_NONE, 255, flicker, 60, 1, BIAS_NONE);
    draw_box(view, 201, -170, 267, 0, 0, 0, 6, 6, 6, MAT_NONE, 255, flicker, 60, 1, BIAS_NONE);
    draw_box(view, 239, -170, 267, 0, 0, 0, 6, 6, 6, MAT_NONE, 255, flicker, 60, 1, BIAS_NONE);
    draw_box(view, 284, -170, 300, 0, 0, 0, 4, 4, 4, MAT_NONE, 150, flicker / 2, 40, 1, BIAS_NONE);
    draw_box(view, 252, -170, 355, 0, 0, 0, 4, 4, 4, MAT_NONE, 150, flicker / 2, 40, 1, BIAS_NONE);
    draw_box(view, 188, -170, 355, 0, 0, 0, 4, 4, 4, MAT_NONE, 150, flicker / 2, 40, 1, BIAS_NONE);
    draw_box(view, 156, -170, 300, 0, 0, 0, 4, 4, 4, MAT_NONE, 150, flicker / 2, 40, 1, BIAS_NONE);
    draw_box(view, 188, -170, 245, 0, 0, 0, 4, 4, 4, MAT_NONE, 150, flicker / 2, 40, 1, BIAS_NONE);
    draw_box(view, 252, -170, 245, 0, 0, 0, 4, 4, 4, MAT_NONE, 150, flicker / 2, 40, 1, BIAS_NONE);
}

static AldVec3 part_position(
    const AldVec3 *base, int32_t facing, int32_t x, int32_t y, int32_t z
) {
    AldVec3 result;
    int32_t rotated_x;
    int32_t rotated_z;
    ald_rotate_xz(facing, x, z, &rotated_x, &rotated_z);
    result.x = base->x + rotated_x;
    result.y = base->y + y;
    result.z = base->z + rotated_z;
    return result;
}

static void draw_part(
    const RenderView *view, const AldVec3 *base, int32_t facing,
    int32_t x, int32_t y, int32_t z, int32_t pitch, int32_t roll,
    int32_t hx, int32_t hy, int32_t hz,
    int32_t material, int32_t r, int32_t g, int32_t b, int32_t emissive
) {
    AldVec3 position = part_position(base, facing, x, y, z);
    draw_box(
        view, position.x, position.y, position.z, facing, pitch, roll,
        hx, hy, hz, material, r, g, b, emissive, BIAS_NONE
    );
}

static void draw_player(const RenderView *view, const AldGame *game) {
    const AldPlayer *player = &game->player;
    int32_t walk = game->player_moving ?
        (isin((int32_t)((game->frame * 24) & (ALD_ANGLE_FULL - 1))) >> 3) : 0;
    int32_t attack_pitch = 0;
    int32_t roll_pitch = 0;

    if (player->state == ALD_ACTOR_ATTACK) {
        int32_t phase = ATTACK_FRAMES - player->state_time;
        phase = ald_clamp(phase, 0, ATTACK_FRAMES);
        attack_pitch = phase < 12 ? phase * 80 : (ATTACK_FRAMES - phase) * 80;
    } else if (player->state == ALD_ACTOR_ROLL) {
        roll_pitch = (ROLL_FRAMES - player->state_time) * 170;
    }

    /* Dark tattered cloak hanging from the shoulders down the back. */
    draw_part(view, &player->position, player->facing,
        0, -72, -20, 0, roll_pitch, 22, 40, 3, MAT_CLOTH, 70, 66, 74, 0);
    draw_part(view, &player->position, player->facing,
        -14, -24, -22, 0, roll_pitch, 6, 14, 3, MAT_CLOTH, 58, 54, 60, 0);
    draw_part(view, &player->position, player->facing,
        8, -20, -22, 0, roll_pitch, 5, 10, 3, MAT_CLOTH, 58, 54, 60, 0);

    /* Torso, broad pauldrons and the visored great-helm with a pointed crest. */
    draw_part(view, &player->position, player->facing,
        0, -82, 0, 0, roll_pitch, 26, 30, 16, MAT_IRON, 120, 120, 132, 0);
    draw_part(view, &player->position, player->facing,
        -30, -106, 0, 0, roll_pitch, 16, 9, 15, MAT_IRON, 130, 130, 142, 0);
    draw_part(view, &player->position, player->facing,
        30, -106, 0, 0, roll_pitch, 16, 9, 15, MAT_IRON, 130, 130, 142, 0);
    draw_part(view, &player->position, player->facing,
        0, -137, 0, 0, roll_pitch, 18, 20, 17, MAT_IRON, 132, 132, 146, 0);
    draw_part(view, &player->position, player->facing,
        0, -134, 16, 0, roll_pitch, 12, 4, 2, MAT_NONE, 20, 20, 24, 0);
    draw_part(view, &player->position, player->facing,
        0, -162, 0, 0, roll_pitch + 512, 5, 9, 5, MAT_IRON, 132, 132, 146, 0);

    /* Legs and walk cycle. */
    draw_part(view, &player->position, player->facing,
        -14, -32, 0, walk, roll_pitch, 10, 35, 12, MAT_IRON, 90, 92, 104, 0);
    draw_part(view, &player->position, player->facing,
        14, -32, 0, -walk, roll_pitch, 10, 35, 12, MAT_IRON, 90, 92, 104, 0);

    /* Left arm carries a heater shield: thin along Z, facing forward. */
    draw_part(view, &player->position, player->facing,
        -38, -82, 0, -walk, roll_pitch, 10, 30, 10, MAT_IRON, 110, 110, 122, 0);
    draw_part(view, &player->position, player->facing,
        -46, -78, 18, -walk, roll_pitch, 16, 26, 4, MAT_IRON, 118, 116, 126, 0);

    /* Right arm holds a longsword with a crossguard. */
    draw_part(view, &player->position, player->facing,
        38, -82, 0, walk + attack_pitch, roll_pitch, 10, 30, 10, MAT_IRON, 110, 110, 122, 0);
    draw_part(view, &player->position, player->facing,
        48, -80, 46, attack_pitch, roll_pitch, 3, 4, 38, MAT_IRON, 150, 150, 160, 0);
    draw_part(view, &player->position, player->facing,
        48, -80, 10, attack_pitch, roll_pitch, 14, 3, 3, MAT_IRON, 96, 84, 70, 0);
    draw_part(view, &player->position, player->facing,
        48, -80, 0, attack_pitch, roll_pitch, 2, 3, 6, MAT_NONE, 40, 28, 24, 0);
}

static void draw_enemy(const RenderView *view, const AldGame *game) {
    const AldEnemy *enemy = &game->enemy;
    int32_t walk = (isin((int32_t)((game->frame * 18) & (ALD_ANGLE_FULL - 1))) >> 4);
    int32_t enemy_pitch = 0;
    int32_t r = 104;
    int32_t g = 96;
    int32_t b = 100;

    if (enemy->state == ALD_ACTOR_DEAD) {
        return;
    }
    if (enemy->state == ALD_ACTOR_HURT && (enemy->state_time & 2)) {
        r = 200;
        g = 90;
        b = 80;
    }
    if (enemy->state == ALD_ACTOR_WINDUP) {
        enemy_pitch = (WINDUP_FRAMES - enemy->state_time) * 24;
    }

    /* Tattered cloak in worn cloth, then the dark armoured body and helm. */
    draw_part(view, &enemy->position, enemy->facing,
        0, -76, -20, 0, 0, 26, 40, 3, MAT_CLOTH, 62, 56, 60, 0);
    draw_part(view, &enemy->position, enemy->facing,
        0, -78, 0, 0, 0, 30, 34, 20, MAT_IRON, r, g, b, 0);
    draw_part(view, &enemy->position, enemy->facing,
        0, -130, 0, 0, 0, 19, 19, 19, MAT_IRON, 110, 100, 90, 0);
    draw_part(view, &enemy->position, enemy->facing,
        -15, -30, 0, walk, 0, 11, 30, 13, MAT_IRON, 84, 80, 86, 0);
    draw_part(view, &enemy->position, enemy->facing,
        15, -30, 0, -walk, 0, 11, 30, 13, MAT_IRON, 84, 80, 86, 0);
    draw_part(view, &enemy->position, enemy->facing,
        -40, -80, 0, -walk - enemy_pitch, 0, 11, 30, 11, MAT_IRON, r, g, b, 0);
    draw_part(view, &enemy->position, enemy->facing,
        40, -80, 0, walk + enemy_pitch, 0, 11, 30, 11, MAT_IRON, r, g, b, 0);
    draw_part(view, &enemy->position, enemy->facing,
        46, -76, 38, enemy_pitch, 0, 5, 5, 40, MAT_IRON, 150, 130, 110, 0);

    if (enemy->state == ALD_ACTOR_WINDUP) {
        int32_t flash = (game->frame & 8) ? 255 : 130;
        draw_box(
            view, enemy->position.x, enemy->position.y - 185, enemy->position.z,
            0, 0, 0, 7, 18, 7, MAT_NONE, flash, 40, 30, 1, BIAS_NONE
        );
    }
}

/* ------------------------------------------------------------------------ */
/* HUD                                                                      */
/* ------------------------------------------------------------------------ */

static void render_hud(const AldGame *game) {
    RenderContext *context = &renderer;
    const AldPlayer *player = &game->player;
    const AldEnemy *enemy = &game->enemy;
    const char *monster = alderich_lore_monster_name("grey-wind");
    const char *banner = "ALDERHELM - OUTER GATE";
    int32_t in_combat;

    /* Souls-style vitals, top-left: HP (red) over stamina (green). */
    draw_bar(context, 8, 8, 112, 5,
        player->health, player->max_health, 190, 28, 28);
    draw_bar(context, 8, 15, 112, 3,
        player->stamina, player->max_stamina, 80, 180, 70);

    /* Foe health, bottom-centre, only while locked on or in combat. */
    in_combat = game->lock_on ||
        enemy->state == ALD_ACTOR_WINDUP ||
        enemy->state == ALD_ACTOR_HURT ||
        enemy->state == ALD_ACTOR_RECOVER ||
        player->state == ALD_ACTOR_ATTACK;
    if (in_combat && enemy->state != ALD_ACTOR_DEAD &&
        player->state != ALD_ACTOR_DEAD) {
        if (monster != NULL) {
            draw_text(context, text_center_x(monster), 200, 0, monster);
        }
        draw_bar(context, 80, 210, 160, 4,
            enemy->health, enemy->max_health, 170, 40, 40);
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
            draw_text(context, text_center_x(banner), 40, 0, banner);
        }
    }

    if (player->state == ALD_ACTOR_DEAD) {
        draw_text(context, text_center_x("YOU DIED"), 110, 0, "YOU DIED");
    }
}

/* ------------------------------------------------------------------------ */
/* Frame flow                                                               */
/* ------------------------------------------------------------------------ */

static void flip_buffers(void) {
    RenderBuffer *draw_buffer = &renderer.buffers[renderer.active];
    RenderBuffer *display_buffer = &renderer.buffers[renderer.active ^ 1];

    DrawSync(0);
    VSync(0);
    PutDispEnv(&display_buffer->disp);
    DrawOTagEnv(&draw_buffer->ot[OT_LENGTH - 1], &draw_buffer->draw);

    renderer.active ^= 1;
    renderer.next_packet = (uint8_t *)renderer.buffers[renderer.active].packets;
    ClearOTagR(renderer.buffers[renderer.active].ot, OT_LENGTH);
    SetDispMask(1);
}

void render_init(void) {
    int32_t i;
    ResetGraph(0);
    SetVideoMode(MODE_NTSC);

    for (i = 0; i < 2; ++i) {
        int32_t y = i * ALD_SCREEN_H;
        SetDefDrawEnv(&renderer.buffers[i].draw, 0, y, ALD_SCREEN_W, ALD_SCREEN_H);
        SetDefDispEnv(&renderer.buffers[i].disp, 0, y, ALD_SCREEN_W, ALD_SCREEN_H);
        setRGB0(&renderer.buffers[i].draw, 24, 27, 35);
        renderer.buffers[i].draw.isbg = 1;
        renderer.buffers[i].draw.dtd = 1;
        ClearOTagR(renderer.buffers[i].ot, OT_LENGTH);
    }
    renderer.active = 0;
    renderer.next_packet = (uint8_t *)renderer.buffers[0].packets;

    InitGeom();
    gte_SetGeomOffset(ALD_SCREEN_W / 2, ALD_SCREEN_H / 2);
    /* Focal length 240 gives roughly a 67 x 53 degree view, which suits the
     * low third-person camera. */
    gte_SetGeomScreen(240);
    FntLoad(960, 0);
    upload_textures();
    PutDrawEnv(&renderer.buffers[0].draw);
    SetDispMask(1);
}

void render_draw(const AldGame *game) {
    RenderView view;
    make_view(&view, &game->camera_eye, &game->camera_target);
    draw_courtyard(&view, game);
    draw_shadow(&view, &game->player.position, 34);
    if (game->enemy.state != ALD_ACTOR_DEAD) {
        draw_shadow(&view, &game->enemy.position, 44);
    }
    draw_player(&view, game);
    draw_enemy(&view, game);
    render_hud(game);
    flip_buffers();
}
