#include <string.h>
#include <psxpad.h>
#include "game.h"
#include "world.h"
#include "overworld.h"
#include "portals.h"

/* All distances, speeds and positions below are 1.19.12 fixed point; plain
 * numbers in ALD_FX(...) are whole world units.  Timings are frames at 60 Hz. */

#define PLAYER_START_Z ALD_FX(-180)
#define ENEMY_START_Z ALD_FX(220)

#define PLAYER_SPEED 9216               /* 2.25 units per frame */
#define ROLL_SPEED ALD_FX(8)
#define ENEMY_SPEED 5120                /* 1.25 units per frame */
#define PLAYER_TURN_RATE 48
#define ENEMY_TURN_RATE 24
#define PLAYER_RADIUS ALD_FX(20)
#define ENEMY_RADIUS ALD_FX(28)
#define ACTOR_PUSH_LIMIT ALD_FX(10)     /* soft separation per frame */

#define PLAYER_MAX_HEALTH 100
#define PLAYER_MAX_STAMINA 100
#define ENEMY_MAX_HEALTH 100

#define ATTACK_COST 25
#define ROLL_COST 20
#define GUARD_COST 18
#define GUARD_DAMAGE_PERCENT 20
#define HURT_DURATION 18
#define STAMINA_DELAY 45
#define GUARD_STAMINA_DELAY 60

#define SWORD_DAMAGE 18
#define COUNTER_DAMAGE 27               /* strike during the enemy's recovery */
#define ENEMY_STRIKE_DAMAGE 12
#define ATTACK_REACH ALD_FX(130)
#define ENEMY_REACH ALD_FX(150)
#define ENEMY_STRIKE_RANGE ALD_FX(105)
#define ENEMY_AIM_LOCK_FRAMES 14        /* facing freezes this late in a windup */

#define KNOCK_SWORD ALD_FX(6)
#define KNOCK_GUARD ALD_FX(3)
#define KNOCK_HURT ALD_FX(5)

#define CAMERA_DISTANCE 380
#define CAMERA_HEIGHT 190
#define CAMERA_TARGET_HEIGHT 85
#define CAMERA_PITCH_MIN (-40)
#define CAMERA_PITCH_MAX 200
#define CAMERA_MIN_FRACTION 1229        /* 0.3 in 1.12: never closer than this */

static int32_t facing_dot(int32_t facing, int32_t dx, int32_t dz) {
    /* dx, dz are fixed-point deltas; scaled down so the 1.12 trig product
     * stays inside 32 bits.  Only the sign and rough size are used. */
    return ((dx >> 8) * isin(facing) + (dz >> 8) * icos(facing)) >> 12;
}

/* Fraction (1.12) of a camera offset that keeps the eye inside +/-limit. */
static int32_t camera_fraction(int32_t origin, int32_t offset, int32_t limit) {
    int32_t room;
    int32_t span = offset >> 4;

    if (span > 0 && origin + offset > limit) {
        room = (limit - origin) >> 4;
        return room <= 0 ? 0 : (room * ALD_ONE) / span;
    }
    if (span < 0 && origin + offset < -limit) {
        room = (origin + limit) >> 4;
        return room <= 0 ? 0 : (room * ALD_ONE) / (-span);
    }
    return ALD_ONE;
}

static void update_camera_position(AldGame *game) {
    AldPlayer *player = &game->player;
    int32_t sine = isin(game->camera_yaw);
    int32_t cosine = icos(game->camera_yaw);
    /* sine/cosine are 1.12 and the distance is whole units, so the product is
     * already 1.19.12. */
    int32_t offset_x = -sine * game->camera_distance;
    int32_t offset_z = -cosine * game->camera_distance;
    int32_t limit = ALD_FX(ALD_CAMERA_LIMIT);
    int32_t fraction = ALD_ONE;
    int32_t part;

    /* Pull the camera in along its boom instead of letting it leave the
     * battlements (or squash it against a wall). */
    part = camera_fraction(player->position.x, offset_x, limit);
    if (part < fraction) {
        fraction = part;
    }
    part = camera_fraction(player->position.z, offset_z, limit);
    if (part < fraction) {
        fraction = part;
    }
    if (fraction < CAMERA_MIN_FRACTION) {
        fraction = CAMERA_MIN_FRACTION;
    }

    game->camera_eye.x = ald_clamp(
        player->position.x + (((offset_x >> 4) * fraction) >> 8), -limit, limit
    );
    /* World -Y is up.  The eye sits above the player, and pitch raises it
     * (more negative Y) or lowers it, never past the floor. */
    game->camera_eye.y = player->position.y -
        ALD_FX(CAMERA_HEIGHT + game->camera_pitch);
    game->camera_eye.z = ald_clamp(
        player->position.z + (((offset_z >> 4) * fraction) >> 8), -limit, limit
    );
    game->camera_target.x = player->position.x;
    game->camera_target.y = player->position.y - ALD_FX(CAMERA_TARGET_HEIGHT);
    game->camera_target.z = player->position.z;
}

static void clamp_to_arena(AldVec3 *position) {
    position->x = ald_clamp(position->x, -ALD_FX(ALD_ARENA_LIMIT), ALD_FX(ALD_ARENA_LIMIT));
    position->y = 0;
    position->z = ald_clamp(position->z, -ALD_FX(ALD_ARENA_LIMIT), ALD_FX(ALD_ARENA_LIMIT));
}

static void set_status(AldGame *game, int32_t status, int32_t duration) {
    game->status = status;
    game->status_time = duration;
    game->status_total = duration;
}

/* Slides a circle out of another circle.  max_push limits the correction per
 * frame (0 = unlimited) so actors separate smoothly instead of teleporting. */
static void push_out(
    AldVec3 *position, int32_t cx, int32_t cz, int32_t min_distance,
    int32_t max_push
) {
    int32_t dx = position->x - cx;
    int32_t dz = position->z - cz;
    int32_t distance = ald_length_xz(dx, dz);
    int32_t overlap;

    if (distance >= min_distance) {
        return;
    }
    overlap = min_distance - distance;
    if (max_push > 0 && overlap > max_push) {
        overlap = max_push;
    }
    if (dx == 0 && dz == 0) {
        dx = ALD_ONE;
    }
    ald_normalize_xz(&dx, &dz, overlap);
    position->x += dx;
    position->z += dz;
}

static void resolve_static(AldVec3 *position, int32_t radius) {
    int32_t i;
    for (i = 0; i < ALD_OBSTACLE_COUNT; ++i) {
        push_out(
            position, ALD_FX(ald_obstacles[i].x), ALD_FX(ald_obstacles[i].z),
            radius + ALD_FX(ald_obstacles[i].radius), 0
        );
    }
    clamp_to_arena(position);
}

static void apply_knockback(AldVec3 *position, int32_t *kx, int32_t *kz) {
    if (*kx == 0 && *kz == 0) {
        return;
    }
    position->x += *kx;
    position->z += *kz;
    *kx = (*kx * 3) / 4;
    *kz = (*kz * 3) / 4;
}

static void knock_away(
    const AldVec3 *from, const AldVec3 *target, int32_t speed,
    int32_t *kx, int32_t *kz
) {
    int32_t dx = target->x - from->x;
    int32_t dz = target->z - from->z;
    ald_normalize_xz(&dx, &dz, speed);
    *kx = dx;
    *kz = dz;
}

static void resolve_player(AldGame *game, int32_t ignore_enemy) {
    AldPlayer *player = &game->player;
    const AldEnemy *enemy = &game->enemy;

    if (!ignore_enemy && enemy->state != ALD_ACTOR_DEAD) {
        push_out(
            &player->position, enemy->position.x, enemy->position.z,
            PLAYER_RADIUS + ENEMY_RADIUS, ACTOR_PUSH_LIMIT
        );
    }
    resolve_static(&player->position, PLAYER_RADIUS);
}

static void resolve_enemy(AldGame *game) {
    AldEnemy *enemy = &game->enemy;
    const AldPlayer *player = &game->player;

    if (player->state != ALD_ACTOR_DEAD && !player_is_invulnerable(game)) {
        push_out(
            &enemy->position, player->position.x, player->position.z,
            PLAYER_RADIUS + ENEMY_RADIUS, ACTOR_PUSH_LIMIT
        );
    }
    resolve_static(&enemy->position, ENEMY_RADIUS);
}

void game_reset(AldGame *game) {
    /* Death and START both restart the *current* local-zone template, not the
     * whole realm: keep which gate/encounter brought us here and the stats
     * that belong to it. */
    int32_t local_zone = game->local_zone;
    int32_t origin_portal = game->origin_portal;
    int32_t encounter_index = game->encounter_index;
    int32_t enemy_health = game->enemy_max_health > 0 ?
        game->enemy_max_health : ENEMY_MAX_HEALTH;
    int32_t enemy_damage = game->enemy_damage;
    int32_t enemy_speed = game->enemy_speed;
    AldVec3 return_position = game->return_position;

    memset(game, 0, sizeof(*game));

    game->zone = ALD_ZONE_LOCAL;
    game->local_zone = local_zone;
    game->origin_portal = origin_portal;
    game->encounter_index = encounter_index;
    game->enemy_max_health = enemy_health;
    game->enemy_damage = enemy_damage;
    game->enemy_speed = enemy_speed;
    game->return_position = return_position;

    game->player.position.x = 0;
    game->player.position.y = 0;
    game->player.position.z = PLAYER_START_Z;
    game->player.facing = 0;
    game->player.health = PLAYER_MAX_HEALTH;
    game->player.max_health = PLAYER_MAX_HEALTH;
    game->player.stamina = PLAYER_MAX_STAMINA;
    game->player.max_stamina = PLAYER_MAX_STAMINA;
    game->player.state = ALD_ACTOR_IDLE;

    game->enemy.position.x = 0;
    game->enemy.position.y = 0;
    game->enemy.position.z = ENEMY_START_Z;
    game->enemy.facing = ALD_ANGLE_HALF;
    game->enemy.health = enemy_health;
    game->enemy.max_health = enemy_health;
    game->enemy.state = ALD_ACTOR_IDLE;
    game->enemy.cooldown = 45;

    game->camera_yaw = 0;
    game->camera_pitch = 0;
    game->camera_distance = CAMERA_DISTANCE;
    game->status = ALD_STATUS_NONE;
    update_camera_position(game);
}

/* Enters the reusable local-zone template with parameters selected by the
 * gate (portal_index >= 0) or road encounter (encounter_index >= 0). */
static void game_enter_local(AldGame *game, int32_t portal_index,
                             int32_t encounter_index) {
    const AldPortal *portal = portal_at_index(portal_index);
    const AldEncounter *encounter = encounter_at_index(encounter_index);
    int32_t health = game->player.health;
    int32_t stamina = game->player.stamina;

    if (encounter_index < 0 || encounter == NULL) {
        encounter_index = -1;
        if (portal == NULL) {
            portal_index = 0;
            portal = portal_at_index(0);
        }
    } else {
        portal_index = -1;
    }

    game->local_zone = portal_index;
    game->origin_portal = portal_index;
    game->encounter_index = encounter_index;
    game->enemy_max_health = encounter != NULL ? encounter->health :
        (portal != NULL ? portal->enemy_health : ENEMY_MAX_HEALTH);
    game->enemy_damage = encounter != NULL ? encounter->damage :
        (portal != NULL ? portal->enemy_damage : ENEMY_STRIKE_DAMAGE);
    game->enemy_speed = encounter != NULL ? encounter->speed :
        (portal != NULL ? portal->enemy_speed : ENEMY_SPEED);

    game_reset(game);
    /* Settlements are a safe haven (full vitals); a road encounter carries
     * whatever wounds the knight already had. */
    if (encounter_index >= 0) {
        game->player.health = health > 0 ? health : 1;
        game->player.stamina = stamina > 0 ? stamina : 0;
    }
}

/* Starts a three-phase seamless zone change: fade out, swap zones on the
 * dark frame, then fade the new zone in. */
void game_begin_transition(AldGame *game, int32_t target_zone,
                           int32_t portal_index, int32_t encounter_index) {
    if (game->transition != 0) {
        return;
    }
    if (target_zone == ALD_ZONE_LOCAL && encounter_index >= 0) {
        /* Remember where to resume on the overworld and keep this wraith
         * from immediately re-triggering the moment we step back out. */
        game->return_position = game->player.position;
        encounter_suppress(encounter_index, ALD_ENCOUNTER_COOLDOWN);
    }
    game->transition = 1;
    game->transition_time = ALD_TRANSITION_FRAMES;
    game->transition_target = target_zone;
    game->transition_portal = portal_index;
    game->transition_encounter = encounter_index;
}

static void update_transition(AldGame *game) {
    if (game->transition == 1) {
        if (game->transition_time > 0) {
            --game->transition_time;
        }
        if (game->transition_time == 0) {
            if (game->transition_target == ALD_ZONE_OVERWORLD) {
                if (game->encounter_index >= 0) {
                    overworld_enter_at(game, game->return_position.x,
                                       game->return_position.z);
                } else {
                    const AldPortal *portal =
                        portal_at_index(game->origin_portal);
                    int32_t px = portal != NULL ? ALD_FX(portal->world_x) :
                        ALD_FX(-48);
                    int32_t pz = portal != NULL ? ALD_FX(portal->world_z) :
                        ALD_FX(-64);
                    /* Arrive just south of the gate, looking north at it. */
                    overworld_enter_at(game, px, pz + ALD_FX(120));
                }
            } else {
                game_enter_local(game, game->transition_portal,
                                 game->transition_encounter);
            }
            game->transition = 2;
            game->transition_time = ALD_TRANSITION_FRAMES;
        }
        return;
    }
    if (game->transition == 2) {
        if (game->transition_time > 0) {
            --game->transition_time;
        }
        if (game->transition_time == 0) {
            game->transition = 0;
        }
    }
}

void game_init(AldGame *game) {
    /* The realm crawl is the spine of the game: start on the overworld at
     * the Alderhelm canonical coordinate.  Every town, harbour and ruin gate
     * now enters the same reusable local-zone template (Step 2.3). */
    memset(game, 0, sizeof(*game));
    overworld_enter(game);
}

int32_t player_is_invulnerable(const AldGame *game) {
    const AldPlayer *player = &game->player;
    return player->state == ALD_ACTOR_ROLL &&
           player->state_time > ALD_ROLL_IFRAME_LAST &&
           player->state_time <= ALD_ROLL_IFRAME_FIRST;
}

static void camera_movement(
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
     * is in stick units (about -128..128), not world units. */
    *dx = (cosine * ix + sine * forward) >> 12;
    *dz = (-sine * ix + cosine * forward) >> 12;
}

static int32_t start_roll(AldGame *game, const AldInput *input) {
    AldPlayer *player = &game->player;
    int32_t dx;
    int32_t dz;

    if (player->stamina < ROLL_COST) {
        return 0;
    }
    camera_movement(game, input, &dx, &dz);
    if (dx == 0 && dz == 0) {
        /* No direction held: back-step away from the camera's view. */
        dx = -isin(game->camera_yaw);
        dz = -icos(game->camera_yaw);
    }
    ald_normalize_xz(&dx, &dz, ALD_ONE);
    if (dx == 0 && dz == 0) {
        return 0;
    }

    player->stamina -= ROLL_COST;
    player->stamina_delay = STAMINA_DELAY;
    player->state = ALD_ACTOR_ROLL;
    player->state_time = ALD_ROLL_DURATION;
    player->roll_x = dx;
    player->roll_z = dz;
    player->attack_hit = 0;
    /* Face the roll so the somersault always tumbles along the movement. */
    player->facing = ald_atan2(dx, dz);
    game->player_moving = 1;
    return 1;
}

static int32_t start_attack(AldGame *game) {
    AldPlayer *player = &game->player;
    if (player->stamina < ATTACK_COST) {
        return 0;
    }
    player->stamina -= ATTACK_COST;
    player->stamina_delay = STAMINA_DELAY;
    player->state = ALD_ACTOR_ATTACK;
    player->state_time = ALD_ATTACK_DURATION;
    player->attack_hit = 0;
    return 1;
}

static void damage_enemy(AldGame *game, int32_t amount) {
    AldEnemy *enemy = &game->enemy;
    enemy->health -= amount;
    if (enemy->health <= 0) {
        enemy->health = 0;
        enemy->state = ALD_ACTOR_DEAD;
        enemy->state_time = ALD_ENEMY_RESPAWN;
        set_status(game, ALD_STATUS_VICTORY, 120);
        game->hitstop = ALD_HITSTOP_FRAMES * 2;
    } else {
        enemy->state = ALD_ACTOR_HURT;
        enemy->state_time = 14;
        set_status(game, ALD_STATUS_HIT, 24);
        game->hitstop = ALD_HITSTOP_FRAMES;
    }
}

static void sword_hit(AldGame *game) {
    AldPlayer *player = &game->player;
    AldEnemy *enemy = &game->enemy;
    int32_t dx = enemy->position.x - player->position.x;
    int32_t dz = enemy->position.z - player->position.z;
    int32_t amount = SWORD_DAMAGE;
    int32_t counter = enemy->state == ALD_ACTOR_RECOVER;

    if (enemy->state == ALD_ACTOR_DEAD ||
        ald_length_xz(dx, dz) > ATTACK_REACH) {
        return;
    }
    if (facing_dot(player->facing, dx, dz) <= 0) {
        return;
    }

    player->attack_hit = 1;
    if (counter) {
        amount = COUNTER_DAMAGE;
    }
    damage_enemy(game, amount);
    knock_away(
        &player->position, &enemy->position, KNOCK_SWORD,
        &enemy->knock_x, &enemy->knock_z
    );
    if (counter && enemy->state != ALD_ACTOR_DEAD) {
        set_status(game, ALD_STATUS_COUNTER, 40);
    }
}

static void damage_player(AldGame *game, int32_t amount) {
    AldPlayer *player = &game->player;
    const AldEnemy *enemy = &game->enemy;
    int32_t edx = enemy->position.x - player->position.x;
    int32_t edz = enemy->position.z - player->position.z;
    int32_t blocked = 0;

    if (player->state == ALD_ACTOR_DEAD) {
        return;
    }
    if (player_is_invulnerable(game)) {
        set_status(game, ALD_STATUS_DODGE, 30);
        return;
    }

    if (player->state == ALD_ACTOR_GUARD &&
        facing_dot(player->facing, edx, edz) > 0 &&
        player->stamina >= GUARD_COST) {
        /* Shield up and facing the blow: chip damage, stamina pays, no stagger. */
        blocked = 1;
        player->stamina -= GUARD_COST;
        player->stamina_delay = GUARD_STAMINA_DELAY;
        amount = (amount * GUARD_DAMAGE_PERCENT + 50) / 100;
        if (amount < 1) {
            amount = 1;
        }
    } else if (player->state == ALD_ACTOR_GUARD) {
        /* Guard broken (no stamina) or struck from behind. */
        player->stamina = 0;
        player->stamina_delay = GUARD_STAMINA_DELAY;
    }

    player->health -= amount;
    if (player->health <= 0) {
        player->health = 0;
        player->state = ALD_ACTOR_DEAD;
        player->state_time = ALD_ENEMY_RESPAWN;
        set_status(game, ALD_STATUS_DEAD, ALD_ENEMY_RESPAWN);
    } else if (blocked) {
        player->state_time = ALD_GUARD_RECOIL;
        knock_away(
            &enemy->position, &player->position, KNOCK_GUARD,
            &player->knock_x, &player->knock_z
        );
        set_status(game, ALD_STATUS_GUARD, 30);
    } else {
        player->state = ALD_ACTOR_HURT;
        player->state_time = HURT_DURATION;
        knock_away(
            &enemy->position, &player->position, KNOCK_HURT,
            &player->knock_x, &player->knock_z
        );
        set_status(game, ALD_STATUS_HIT, 30);
    }
}

static void update_player(AldGame *game, const AldInput *input) {
    AldPlayer *player = &game->player;
    int32_t guard_held;
    int32_t dx;
    int32_t dz;

    if (player->stamina_delay > 0) {
        --player->stamina_delay;
    } else if (player->stamina < player->max_stamina &&
               player->state != ALD_ACTOR_GUARD) {
        ++player->stamina;
    }
    game->player_moving = 0;

    apply_knockback(&player->position, &player->knock_x, &player->knock_z);
    /* Knockback can carry the actor anywhere, including while dead or staggered. */
    resolve_static(&player->position, PLAYER_RADIUS);

    if (player->state == ALD_ACTOR_DEAD) {
        if (player->state_time > 0) {
            --player->state_time;
        }
        if (player->state_time == 0) {
            game_reset(game);
        }
        return;
    }

    if (player->state == ALD_ACTOR_ROLL) {
        player->position.x += ald_mul(player->roll_x, ROLL_SPEED);
        player->position.z += ald_mul(player->roll_z, ROLL_SPEED);
        /* Rolling through the foe is allowed while invulnerable. */
        resolve_player(game, player_is_invulnerable(game));
        game->player_moving = 1;
        if (player->state_time > 0) {
            --player->state_time;
        }
        if (player->state_time == 0) {
            player->state = ALD_ACTOR_IDLE;
        }
        return;
    }

    if (player->state == ALD_ACTOR_ATTACK) {
        if (player->state_time == ALD_ATTACK_HIT_FRAME && !player->attack_hit) {
            sword_hit(game);
        }
        if (player->state_time > 0) {
            --player->state_time;
        }
        if (player->state_time == 0) {
            player->state = ALD_ACTOR_IDLE;
        }
        resolve_player(game, 0);
        return;
    }

    if (player->state == ALD_ACTOR_HURT) {
        if (player->state_time > 0) {
            --player->state_time;
        }
        if (player->state_time == 0) {
            player->state = ALD_ACTOR_IDLE;
        }
        resolve_player(game, 0);
        return;
    }

    /* Free control (idle or guarding). */
    if ((input->pressed & (PAD_CIRCLE | PAD_CROSS)) && start_roll(game, input)) {
        return;
    }
    if ((input->pressed & PAD_SQUARE) && start_attack(game)) {
        return;
    }

    /* L2 always guards.  L1 guards too, unless a D-pad direction is held: then
     * it is the camera-orbit modifier instead. */
    guard_held = (input->held & PAD_L2) ||
        ((input->held & PAD_L1) &&
         !(input->held & (PAD_UP | PAD_DOWN | PAD_LEFT | PAD_RIGHT)));
    if (guard_held) {
        if (player->state != ALD_ACTOR_GUARD) {
            player->state = ALD_ACTOR_GUARD;
            player->state_time = 0;
        } else if (player->state_time > 0) {
            --player->state_time;       /* block-recoil animation timer */
        }
    } else {
        player->state = ALD_ACTOR_IDLE;
    }

    camera_movement(game, input, &dx, &dz);
    if (dx != 0 || dz != 0) {
        int32_t strength = ald_length_xz(dx, dz);
        int32_t speed;
        if (strength > 128) {
            strength = 128;
        }
        speed = (PLAYER_SPEED * strength) >> 7;
        if (player->state == ALD_ACTOR_GUARD) {
            speed >>= 1;
        }
        ald_normalize_xz(&dx, &dz, speed);
        if (dx != 0 || dz != 0) {
            player->position.x += dx;
            player->position.z += dz;
            player->walk_distance += ald_length_xz(dx, dz);
            game->player_moving = 1;
            if (!game->lock_on) {
                int32_t desired = ald_atan2(dx, dz);
                player->facing = ald_angle_approach(
                    player->facing, desired, PLAYER_TURN_RATE
                );
            }
        } else {
            player->walk_distance = 0;
        }
    } else {
        player->walk_distance = 0;
    }
    resolve_player(game, 0);
}

static void update_enemy(AldGame *game) {
    AldEnemy *enemy = &game->enemy;
    AldPlayer *player = &game->player;
    int32_t dx = player->position.x - enemy->position.x;
    int32_t dz = player->position.z - enemy->position.z;
    int32_t distance = ald_length_xz(dx, dz);
    int32_t desired = ald_atan2(dx, dz);
    int32_t aim_locked = enemy->state == ALD_ACTOR_WINDUP &&
                         enemy->state_time <= ENEMY_AIM_LOCK_FRAMES;

    apply_knockback(&enemy->position, &enemy->knock_x, &enemy->knock_z);
    resolve_enemy(game);

    if (enemy->cooldown > 0) {
        --enemy->cooldown;
    }
    /* The swing commits to a direction at the end of the windup, so stepping
     * aside or rolling behind the foe makes it miss. */
    if (enemy->state != ALD_ACTOR_DEAD && !aim_locked) {
        enemy->facing = ald_angle_approach(enemy->facing, desired, ENEMY_TURN_RATE);
    }

    if (enemy->state == ALD_ACTOR_DEAD) {
        if (enemy->state_time > 0) {
            --enemy->state_time;
        }
        if (enemy->state_time == 0) {
            enemy->position.x = 0;
            enemy->position.y = 0;
            enemy->position.z = ENEMY_START_Z;
            enemy->knock_x = 0;
            enemy->knock_z = 0;
            enemy->walk_distance = 0;
            enemy->health = enemy->max_health;
            enemy->state = ALD_ACTOR_IDLE;
            enemy->cooldown = 60;
        }
        return;
    }
    if (player->state == ALD_ACTOR_DEAD) {
        return;
    }

    if (enemy->state == ALD_ACTOR_HURT) {
        if (enemy->state_time > 0) {
            --enemy->state_time;
        }
        if (enemy->state_time == 0) {
            enemy->state = ALD_ACTOR_IDLE;
            enemy->cooldown = 45;
        }
        return;
    }

    if (enemy->state == ALD_ACTOR_WINDUP) {
        if (enemy->state_time > 0) {
            --enemy->state_time;
        }
        if (enemy->state_time == 0) {
            /* The blow only lands on a target in front of the swing. */
            if (distance <= ENEMY_REACH &&
                facing_dot(enemy->facing, dx, dz) > 0) {
                damage_player(game, game->enemy_damage > 0 ?
                    game->enemy_damage : ENEMY_STRIKE_DAMAGE);
            }
            enemy->state = ALD_ACTOR_RECOVER;
            enemy->state_time = ALD_ENEMY_RECOVER;
            enemy->cooldown = 90;
            if (game->status != ALD_STATUS_DEAD) {
                /* Open for a counter-strike while the foe recovers. */
                set_status(game, ALD_STATUS_COUNTER, ALD_ENEMY_RECOVER);
            }
        }
        return;
    }

    if (enemy->state == ALD_ACTOR_RECOVER) {
        if (enemy->state_time > 0) {
            --enemy->state_time;
        }
        if (enemy->state_time == 0) {
            enemy->state = ALD_ACTOR_IDLE;
        }
        return;
    }

    if (distance > ENEMY_STRIKE_RANGE) {
        ald_normalize_xz(&dx, &dz, game->enemy_speed > 0 ?
            game->enemy_speed : ENEMY_SPEED);
        enemy->position.x += dx;
        enemy->position.z += dz;
        /* March cadence is distance driven, exactly like the hero's: the
         * renderer strides the sentinel on ALD_STRIDE_STEP, so the legs can
         * never outrun the ground it actually covers. */
        enemy->walk_distance += ald_length_xz(dx, dz);
        resolve_enemy(game);
    } else {
        enemy->walk_distance = 0;
        if (enemy->cooldown == 0) {
            enemy->state = ALD_ACTOR_WINDUP;
            enemy->state_time = ALD_ENEMY_WINDUP;
        }
    }
}

static void update_camera_input(AldGame *game, const AldInput *input) {
    if (ald_abs(input->look_x) > 18) {
        game->camera_yaw = ald_angle_wrap(game->camera_yaw + (input->look_x >> 2));
    }
    if (ald_abs(input->look_y) > 18) {
        game->camera_pitch = ald_clamp(
            game->camera_pitch + (input->look_y >> 3),
            CAMERA_PITCH_MIN, CAMERA_PITCH_MAX
        );
    }

    /* Digital-pad orbit: hold L1 and use the direction buttons.  input.c keeps
     * the D-pad out of the movement vector while L1 is held, so the character
     * stands still while the camera turns. */
    if (input->held & PAD_L1) {
        if (input->held & PAD_LEFT) {
            game->camera_yaw = ald_angle_wrap(game->camera_yaw - 20);
        } else if (input->held & PAD_RIGHT) {
            game->camera_yaw = ald_angle_wrap(game->camera_yaw + 20);
        }
        if (input->held & PAD_UP) {
            game->camera_pitch = ald_clamp(
                game->camera_pitch + 6, CAMERA_PITCH_MIN, CAMERA_PITCH_MAX
            );
        } else if (input->held & PAD_DOWN) {
            game->camera_pitch = ald_clamp(
                game->camera_pitch - 6, CAMERA_PITCH_MIN, CAMERA_PITCH_MAX
            );
        }
    }
}

static void update_soft_lock(AldGame *game, const AldInput *input) {
    if ((input->held & PAD_R1) && game->enemy.state != ALD_ACTOR_DEAD &&
        game->player.state != ALD_ACTOR_DEAD) {
        int32_t desired = ald_atan2(
            game->enemy.position.x - game->player.position.x,
            game->enemy.position.z - game->player.position.z
        );
        game->camera_yaw = ald_angle_approach(game->camera_yaw, desired, 18);
        /* A roll keeps the heading it was launched with. */
        if (game->player.state != ALD_ACTOR_ROLL) {
            game->player.facing = ald_angle_approach(
                game->player.facing, desired, 30
            );
        }
        game->lock_on = 1;
    } else {
        game->lock_on = 0;
    }
}

void game_update(AldGame *game, const AldInput *input) {
    AldInput frame_input;

    /* Fades freeze simulation for ~1/3 s on either side of the zone swap. */
    if (game->transition != 0) {
        update_transition(game);
        return;
    }

    if (game->zone == ALD_ZONE_OVERWORLD) {
        overworld_update(game, input);
        return;
    }

    /* START, or CROSS before the ruined arch, returns to the realm. */
    {
        int64_t dx = ALD_FX(220) - game->player.position.x;
        int64_t dz = ALD_FX(370) - game->player.position.z;
        int64_t limit = (int64_t)ALD_EXIT_PROMPT_RADIUS * ALD_EXIT_PROMPT_RADIUS;
        game->exit_prompt = (dx * dx + dz * dz) < limit;
    }
    if (input->pressed & PAD_START ||
        (game->exit_prompt && (input->pressed & PAD_CROSS))) {
        game_begin_transition(game, ALD_ZONE_OVERWORLD, -1, -1);
        return;
    }

    /* Hit-stop: a few frozen frames sell the impact.  Presses made meanwhile
     * are buffered so a dodge tapped during the freeze is not lost. */
    if (game->hitstop > 0) {
        --game->hitstop;
        game->buffered_pressed |= input->pressed;
        update_camera_position(game);
        return;
    }
    frame_input = *input;
    frame_input.pressed |= game->buffered_pressed;
    game->buffered_pressed = 0;

    ++game->frame;
    if (game->status_time > 0) {
        --game->status_time;
    } else {
        game->status = ALD_STATUS_NONE;
    }

    update_camera_input(game, &frame_input);
    update_soft_lock(game, &frame_input);
    update_player(game, &frame_input);
    update_enemy(game);
    update_camera_position(game);
}
