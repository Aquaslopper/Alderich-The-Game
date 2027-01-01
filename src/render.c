#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <psxgpu.h>
#include <psxgte.h>
#include <inline_c.h>
#include "render.h"
#include "lore.h"

#define OT_LENGTH 512
#define PACKET_WORDS 8192
#define PACKET_BYTES (PACKET_WORDS * 4)
#define NEAR_CLIP 40
#define FOG_NEAR 650
#define FOG_FAR 2600
#define ATTACK_FRAMES 24
#define ROLL_FRAMES 24
#define WINDUP_FRAMES 36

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

static RenderContext renderer;

static const AldFace box_faces[6] = {
    { 0, 3, 2, 1, 4, 150 },
    { 4, 5, 6, 7, 4, 190 },
    { 0, 4, 7, 3, 4, 135 },
    { 1, 2, 6, 5, 4, 175 },
    { 0, 1, 5, 4, 4, 235 },
    { 3, 7, 6, 2, 4, 85 }
};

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

static void *allocate_primitive(RenderContext *context, int32_t z, size_t size) {
    void *primitive;
    if (z < 1) {
        z = 1;
    }
    if (z >= OT_LENGTH - 1) {
        z = OT_LENGTH - 2;
    }
    primitive = allocate_packet(context, size);
    if (primitive != NULL) {
        addPrim(context->buffers[context->active].ot + z, primitive);
    }
    return primitive;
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

static void cross_product(
    const SVECTOR *a, const SVECTOR *b, VECTOR *out
) {
    out->vx = ((a->vy * b->vz) - (a->vz * b->vy)) >> 12;
    out->vy = ((a->vz * b->vx) - (a->vx * b->vz)) >> 12;
    out->vz = ((a->vx * b->vy) - (a->vy * b->vx)) >> 12;
}

/* Fixed-point look-at matrix, equivalent to the SDK example's helper. */
static void make_view(
    MATRIX *matrix, const AldVec3 *eye, const AldVec3 *at
) {
    VECTOR taxis;
    VECTOR position;
    VECTOR transformed;
    SVECTOR zaxis;
    SVECTOR xaxis;
    SVECTOR yaxis;
    SVECTOR up;

    taxis.vx = at->x - eye->x;
    taxis.vy = at->y - eye->y;
    taxis.vz = at->z - eye->z;
    if (taxis.vx == 0 && taxis.vy == 0 && taxis.vz == 0) {
        zaxis.vx = 0;
        zaxis.vy = 0;
        zaxis.vz = ONE;
        zaxis.pad = 0;
    } else {
        VectorNormalS(&taxis, &zaxis);
    }

    up.vx = 0;
    up.vy = -ONE;
    up.vz = 0;
    up.pad = 0;
    cross_product(&zaxis, &up, &taxis);
    VectorNormalS(&taxis, &xaxis);
    cross_product(&zaxis, &xaxis, &taxis);
    VectorNormalS(&taxis, &yaxis);

    matrix->m[0][0] = xaxis.vx;
    matrix->m[1][0] = yaxis.vx;
    matrix->m[2][0] = zaxis.vx;
    matrix->m[0][1] = xaxis.vy;
    matrix->m[1][1] = yaxis.vy;
    matrix->m[2][1] = zaxis.vy;
    matrix->m[0][2] = xaxis.vz;
    matrix->m[1][2] = yaxis.vz;
    matrix->m[2][2] = zaxis.vz;

    position.vx = -eye->x;
    position.vy = -eye->y;
    position.vz = -eye->z;
    ApplyMatrixLV(matrix, &position, &transformed);
    TransMatrix(matrix, &transformed);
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

static int32_t interpolate_coordinate(
    int32_t start, int32_t end, int32_t amount
) {
    int64_t delta = (int64_t)end - start;
    return start + (int32_t)((delta * amount) / ONE);
}

/* Sutherland-Hodgman clipping against the camera's near Z plane.  The
 * interpolation fraction is 1.19.12 fixed point; integer math is sufficient. */
static int32_t clip_near_polygon(
    const VECTOR *input, int32_t count, VECTOR *output
) {
    int32_t output_count = 0;
    int32_t i;

    for (i = 0; i < count; ++i) {
        const VECTOR *current = &input[i];
        const VECTOR *next = &input[(i + 1) % count];
        int32_t current_inside = current->vz >= NEAR_CLIP;
        int32_t next_inside = next->vz >= NEAR_CLIP;

        if (current_inside) {
            output[output_count++] = *current;
        }
        if (current_inside != next_inside) {
            int64_t numerator = (int64_t)(NEAR_CLIP - current->vz) * ONE;
            int64_t denominator = (int64_t)next->vz - current->vz;
            int64_t absolute_numerator = numerator < 0 ? -numerator : numerator;
            int64_t absolute_denominator = denominator < 0 ? -denominator : denominator;
            int32_t amount = (int32_t)(
                (absolute_numerator + absolute_denominator / 2) /
                absolute_denominator
            );
            VECTOR *intersection = &output[output_count++];

            intersection->vx = interpolate_coordinate(
                current->vx, next->vx, amount
            );
            intersection->vy = interpolate_coordinate(
                current->vy, next->vy, amount
            );
            intersection->vz = NEAR_CLIP;
        }
    }
    return output_count;
}

static void transform_face_vertices(
    MATRIX *combined, const SVECTOR *vertices, const AldFace *face,
    VECTOR *camera
) {
    int32_t indices[4];
    int32_t count = face->sides == 4 ? 4 : 3;
    int32_t i;

    indices[0] = face->v0;
    indices[1] = face->v1;
    indices[2] = face->v2;
    indices[3] = face->v3;
    for (i = 0; i < count; ++i) {
        VECTOR source;
        source.vx = vertices[indices[i]].vx;
        source.vy = vertices[indices[i]].vy;
        source.vz = vertices[indices[i]].vz;
        ApplyMatrixLV(combined, &source, &camera[i]);
    }
}

static void draw_mesh(
    MATRIX *view, SVECTOR *vertices, const AldFace *faces, int32_t face_count,
    SVECTOR *rotation, VECTOR *position,
    int32_t base_r, int32_t base_g, int32_t base_b, int32_t emissive
) {
    RenderContext *context = &renderer;
    MATRIX world;
    MATRIX combined;
    int32_t i;

    RotMatrix(rotation, &world);
    TransMatrix(&world, position);
    CompMatrixLV(view, &world, &combined);

    for (i = 0; i < face_count; ++i) {
        const AldFace *face = &faces[i];
        VECTOR camera[4];
        VECTOR clipped[6];
        SVECTOR projection[6];
        MATRIX identity;
        int32_t count = face->sides == 4 ? 4 : 3;
        int32_t clipped_count;
        int32_t j;

        transform_face_vertices(&combined, vertices, face, camera);
        clipped_count = clip_near_polygon(camera, count, clipped);
        if (clipped_count < 3) {
            continue;
        }

        /* GTE vertex registers are 16-bit.  The arena is deliberately small;
         * clamping only affects extreme off-screen clipping intersections. */
        for (j = 0; j < clipped_count; ++j) {
            projection[j].vx = (int16_t)ald_clamp(clipped[j].vx, -32768, 32767);
            projection[j].vy = (int16_t)ald_clamp(clipped[j].vy, -32768, 32767);
            projection[j].vz = (int16_t)ald_clamp(clipped[j].vz, -32768, 32767);
            projection[j].pad = 0;
        }

        /* The vertices above are already in camera space.  Use an identity
         * transform for perspective projection instead of transforming twice. */
        memset(&identity, 0, sizeof(identity));
        identity.m[0][0] = ONE;
        identity.m[1][1] = ONE;
        identity.m[2][2] = ONE;
        gte_SetRotMatrix(&identity);
        gte_SetTransMatrix(&identity);

        /* A clipped quad can have five vertices.  A triangle fan handles both
         * the original triangles and every clipped polygon shape. */
        for (j = 1; j < clipped_count - 1; ++j) {
            DVECTOR points[3];
            int32_t depths[3];
            int32_t depth_average;
            int32_t ot_average;
            int32_t ot_index;
            uint8_t r;
            uint8_t g;
            uint8_t b;
            POLY_F3 *polygon;

            gte_ldv3(
                &projection[0], &projection[j], &projection[j + 1]
            );
            gte_rtpt();
            gte_stsz3(&depths[0], &depths[1], &depths[2]);
            gte_stsxy3(&points[0], &points[1], &points[2]);
            gte_avsz3();
            gte_stotz(&ot_average);

            depth_average = (depths[0] + depths[1] + depths[2]) / 3;
            if (depths[0] < NEAR_CLIP || depths[1] < NEAR_CLIP ||
                depths[2] < NEAR_CLIP || depth_average <= 0 ||
                outside_screen(points, 3)) {
                continue;
            }

            /* SDK InitGeom scales OTZ for its ordering-table convention. */
            ot_index = ot_average >> 2;
            if (ot_index < 1) {
                ot_index = 1;
            } else if (ot_index >= OT_LENGTH - 1) {
                ot_index = OT_LENGTH - 2;
            }
            fog_shade(
                depth_average, face->shade, emissive,
                base_r, base_g, base_b, &r, &g, &b
            );

            polygon = (POLY_F3 *)allocate_primitive(
                context, ot_index, sizeof(POLY_F3)
            );
            if (polygon == NULL) {
                continue;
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

static void draw_box(
    MATRIX *view, int32_t x, int32_t y, int32_t z,
    int32_t yaw, int32_t pitch, int32_t roll,
    int32_t hx, int32_t hy, int32_t hz,
    int32_t r, int32_t g, int32_t b, int32_t emissive
) {
    SVECTOR vertices[8];
    SVECTOR rotation;
    VECTOR position;
    AldFace faces[6];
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
    for (i = 0; i < 6; ++i) {
        faces[i] = box_faces[i];
    }
    draw_mesh(
        view, vertices, faces, 6, &rotation, &position, r, g, b, emissive
    );
}

static void draw_world_quad(
    MATRIX *view, int32_t x, int32_t z, int32_t half,
    int32_t r, int32_t g, int32_t b
) {
    SVECTOR vertices[4];
    SVECTOR rotation = { 0, 0, 0, 0 };
    VECTOR position = { 0, 0, 0 };
    AldFace face = { 0, 1, 2, 3, 4, 255 };

    vertices[0].vx = x - half; vertices[0].vy = -1; vertices[0].vz = z - half;
    vertices[1].vx = x + half; vertices[1].vy = -1; vertices[1].vz = z - half;
    vertices[2].vx = x + half; vertices[2].vy = -1; vertices[2].vz = z + half;
    vertices[3].vx = x - half; vertices[3].vy = -1; vertices[3].vz = z + half;
    vertices[0].pad = vertices[1].pad = vertices[2].pad = vertices[3].pad = 0;
    draw_mesh(
        view, vertices, &face, 1, &rotation, &position, r, g, b, 0
    );
}

static void draw_courtyard(MATRIX *view, const AldGame *game) {
    int32_t x;
    int32_t z;
    int32_t flicker = 190 + (int32_t)((game->frame >> 3) & 31);

    /* Stone slab and individually shaded paving stones. */
    draw_box(view, 0, 16, 0, 0, 0, 0, 540, 16, 540, 43, 46, 53, 0);
    for (z = -420; z <= 420; z += 120) {
        for (x = -420; x <= 420; x += 120) {
            int32_t alternate = ((x / 120 + z / 120) & 1) != 0;
            draw_world_quad(
                view, x, z, 58,
                alternate ? 70 : 55, alternate ? 72 : 57,
                alternate ? 80 : 65
            );
        }
    }

    /* Low perimeter walls leave the camera above the greybox skyline. */
    draw_box(view, 0, -60, -540, 0, 0, 0, 540, 60, 20,  70,  70,  80, 0);
    draw_box(view, 0, -60,  540, 0, 0, 0, 540, 60, 20,  70,  70,  80, 0);
    draw_box(view, -540, -60, 0, 0, 0, 0, 20, 60, 540,  70,  70,  80, 0);
    draw_box(view,  540, -60, 0, 0, 0, 0, 20, 60, 540,  70,  70,  80, 0);

    for (z = -540; z <= 540; z += 270) {
        draw_box(view, -540, -90, z, 0, 0, 0, 24, 90, 24, 105, 105, 112, 0);
        draw_box(view,  540, -90, z, 0, 0, 0, 24, 90, 24, 105, 105, 112, 0);
    }

    /* The Far Lantern: a bright, gently flickering landmark. */
    draw_box(view, 220, -80, 300, 0, 0, 0, 8, 80, 8, 65, 58, 48, 0);
    draw_box(view, 220, -170, 300, 0, 0, 0, 23, 28, 23, 255, flicker, 65, 1);
    draw_box(view, 220, -202, 300, 0, 0, 0, 29, 7, 29,  70,  60,  40, 0);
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
    MATRIX *view, const AldVec3 *base, int32_t facing,
    int32_t x, int32_t y, int32_t z, int32_t pitch, int32_t roll,
    int32_t hx, int32_t hy, int32_t hz,
    int32_t r, int32_t g, int32_t b, int32_t emissive
) {
    AldVec3 position = part_position(base, facing, x, y, z);
    draw_box(
        view, position.x, position.y, position.z, facing, pitch, roll,
        hx, hy, hz, r, g, b, emissive
    );
}

static void draw_player(MATRIX *view, const AldGame *game) {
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

    draw_part(view, &player->position, player->facing,
        0, -82, 0, 0, roll_pitch, 28, 36, 18, 75, 100, 125, 0);
    draw_part(view, &player->position, player->facing,
        0, -137, 0, 0, roll_pitch, 18, 18, 18, 145, 150, 155, 0);
    draw_part(view, &player->position, player->facing,
        -14, -32, 0, walk, roll_pitch, 10, 35, 12,  60, 65, 75, 0);
    draw_part(view, &player->position, player->facing,
        14, -32, 0, -walk, roll_pitch, 10, 35, 12,  60, 65, 75, 0);
    draw_part(view, &player->position, player->facing,
        -38, -82, 0, -walk, roll_pitch, 10, 30, 10, 75, 100, 125, 0);
    draw_part(view, &player->position, player->facing,
        38, -82, 0, walk + attack_pitch, roll_pitch, 10, 30, 10, 75, 100, 125, 0);
    draw_part(view, &player->position, player->facing,
        -46, -82, 12, -walk, roll_pitch, 8, 25, 20, 90, 75, 55, 0);
    draw_part(view, &player->position, player->facing,
        48, -80, 38, attack_pitch, roll_pitch, 4, 5, 45, 190, 200, 210, 0);
}

static void draw_enemy(MATRIX *view, const AldGame *game) {
    const AldEnemy *enemy = &game->enemy;
    int32_t walk = (isin((int32_t)((game->frame * 18) & (ALD_ANGLE_FULL - 1))) >> 4);
    int32_t enemy_pitch = 0;
    int32_t r = 125;
    int32_t g =  70;
    int32_t b = 55;

    if (enemy->state == ALD_ACTOR_DEAD) {
        return;
    }
    if (enemy->state == ALD_ACTOR_HURT && (enemy->state_time & 2)) {
        r = 210;
        g = 100;
    }
    if (enemy->state == ALD_ACTOR_WINDUP) {
        enemy_pitch = (WINDUP_FRAMES - enemy->state_time) * 24;
    }

    draw_part(view, &enemy->position, enemy->facing,
        0, -78, 0, 0, 0, 30, 34, 20, r, g, b, 0);
    draw_part(view, &enemy->position, enemy->facing,
        0, -130, 0, 0, 0, 19, 19, 19, 110, 100, 85, 0);
    draw_part(view, &enemy->position, enemy->facing,
        -15, -30, 0, walk, 0, 11, 30, 13,  70,  60,  50, 0);
    draw_part(view, &enemy->position, enemy->facing,
        15, -30, 0, -walk, 0, 11, 30, 13,  70,  60,  50, 0);
    draw_part(view, &enemy->position, enemy->facing,
        -40, -80, 0, -walk - enemy_pitch, 0, 11, 30, 11, r, g, b, 0);
    draw_part(view, &enemy->position, enemy->facing,
        40, -80, 0, walk + enemy_pitch, 0, 11, 30, 11, r, g, b, 0);
    draw_part(view, &enemy->position, enemy->facing,
        46, -76, 38, enemy_pitch, 0, 5, 5, 40, 150, 130, 110, 0);

    if (enemy->state == ALD_ACTOR_WINDUP) {
        int32_t flash = (game->frame & 8) ? 255 : 130;
        draw_box(
            view, enemy->position.x, enemy->position.y - 185, enemy->position.z,
            0, 0, 0, 7, 18, 7, flash,  40,  30, 1
        );
    }
}

static void append_character(
    char **cursor, char *end, char value
) {
    if (*cursor < end - 1) {
        **cursor = value;
        ++*cursor;
        **cursor = '\0';
    }
}

static void append_text(
    char **cursor, char *end, const char *text
) {
    while (*text != '\0') {
        append_character(cursor, end, *text);
        ++text;
    }
}

static void append_integer(
    char **cursor, char *end, int32_t value
) {
    char digits[12];
    uint32_t magnitude;
    int32_t count = 0;

    if (value < 0) {
        append_character(cursor, end, '-');
        magnitude = (uint32_t)(-(value + 1)) + 1;
    } else {
        magnitude = (uint32_t)value;
    }
    do {
        digits[count++] = (char)('0' + (magnitude % 10));
        magnitude /= 10;
    } while (magnitude != 0);
    while (count > 0) {
        append_character(cursor, end, digits[--count]);
    }
}

static void format_vitals_status(
    char *output, size_t capacity, int32_t stamina, int32_t health
) {
    char *cursor = output;
    char *end = output + capacity;
    if (capacity == 0) {
        return;
    }
    output[0] = '\0';
    append_text(&cursor, end, "STAMINA ");
    append_integer(&cursor, end, stamina);
    append_text(&cursor, end, "  HP ");
    append_integer(&cursor, end, health);
}

static void format_death_status(
    char *output, size_t capacity, const char *monster
) {
    char *cursor = output;
    char *end = output + capacity;
    if (capacity == 0) {
        return;
    }
    output[0] = '\0';
    append_text(&cursor, end, monster);
    append_text(&cursor, end, " TAKES YOU - START");
}

static void render_hud(const AldGame *game) {
    RenderContext *context = &renderer;
    const char *town = alderich_lore_town_name("alderhelm");
    const char *monster = alderich_lore_monster_name("grey-wind");
    const char *artifact = alderich_lore_artifact_name("far-lantern");
    const char *hero = alderich_lore_hero_name("alderhelm-knight");
    char status[96];

    draw_tile(context, 4, 4, 184, 48, 1, 8, 10, 16);
    draw_text(context, 8, 6, 0, "ALDERICH");
    draw_text(context, 8, 14, 0, town);
    draw_text(context, 8, 22, 0, monster);
    draw_text(context, 8, 30, 0, artifact);
    draw_text(context, 8, 38, 0, hero);

    draw_text(context, 194, 6, 0, monster);
    draw_bar(context, 194, 18, 118, 6,
        game->enemy.health, game->enemy.max_health, 170,  50, 45);
    draw_text(context, 194, 28, 0, "ENEMY DUMMY");

    draw_text(context, 8, 184, 0, "HP");
    draw_bar(context, 28, 184, 100, 5,
        game->player.health, game->player.max_health, 180,  50, 55);
    draw_text(context, 8, 194, 0, "STAM");
    draw_bar(context, 42, 194, 86, 5,
        game->player.stamina, game->player.max_stamina,  70, 170, 80);
    draw_text(context, 194, 184, 0, "FOE");
    draw_bar(context, 222, 184, 90, 5,
        game->enemy.health, game->enemy.max_health, 170,  50, 45);

    if (game->enemy.state == ALD_ACTOR_WINDUP) {
        draw_text(context, 194, 198, 0, "COUNTER!");
    } else if (game->lock_on) {
        draw_text(context, 194, 198, 0, "R1 SOFT LOCK");
    } else if (game->player.state == ALD_ACTOR_ROLL) {
        draw_text(context, 194, 198, 0, "INVULNERABLE");
    } else {
        draw_text(context, 194, 198, 0, "SQUARE: HIT");
    }

    if (game->status == ALD_STATUS_DODGE) {
        draw_text(context, 8, 206, 0, "DODGED");
    } else if (game->status == ALD_STATUS_HIT) {
        draw_text(context, 8, 206, 0, "HIT CONNECTED");
    } else if (game->player.state == ALD_ACTOR_DEAD) {
        format_death_status(status, sizeof(status), monster);
        draw_text(context, 8, 206, 0, status);
    } else {
        format_vitals_status(
            status, sizeof(status), game->player.stamina, game->player.health
        );
        draw_text(context, 8, 206, 0, status);
    }
    draw_text(context, 8, 218, 0, "R1 LOCK  CIRCLE/CROSS: ROLL");
    draw_text(context, 8, 228, 0, "D-PAD MOVE  L1+DPAD ORBIT");
}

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
    gte_SetGeomScreen(ALD_SCREEN_W / 2);
    FntLoad(960, 0);
    PutDrawEnv(&renderer.buffers[0].draw);
    SetDispMask(1);
}

void render_draw(const AldGame *game) {
    MATRIX view;
    make_view(&view, &game->camera_eye, &game->camera_target);
    draw_courtyard(&view, game);
    draw_player(&view, game);
    draw_enemy(&view, game);
    render_hud(game);
    flip_buffers();
}
