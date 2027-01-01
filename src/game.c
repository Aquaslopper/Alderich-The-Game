#include <string.h>
#include <psxpad.h>
#include "game.h"

#define ARENA_LIMIT 500
#define PLAYER_START_Z (-180)
#define ENEMY_START_Z 220

#define PLAYER_SPEED 3
#define ROLL_SPEED 8
#define PLAYER_MAX_HEALTH 100
#define PLAYER_MAX_STAMINA 100
#define ENEMY_MAX_HEALTH 100

#define ATTACK_COST 25
#define ROLL_COST 20
#define ATTACK_DURATION 24
#define ROLL_DURATION 24
#define HURT_DURATION 18
#define ENEMY_WINDUP 36
#define ENEMY_RECOVER 30
#define ENEMY_RESPAWN 240

#define CAMERA_DISTANCE 380
#define CAMERA_HEIGHT 190
#define CAMERA_TARGET_HEIGHT 85
#define CAMERA_PITCH_MIN (-40)
#define CAMERA_PITCH_MAX 200


static void update_camera_position(AldGame *game) {
    AldPlayer *player = &game->player;
    int32_t sine = isin(game->camera_yaw);
    int32_t cosine = icos(game->camera_yaw);

    game->camera_eye.x = player->position.x - ((sine * game->camera_distance) >> 12);
    /* World -Y is up.  The eye sits above the player, and pitch raises it
     * (more negative Y) or lowers it, never past the floor. */
    game->camera_eye.y = player->position.y - CAMERA_HEIGHT - game->camera_pitch;
    game->camera_eye.z = player->position.z - ((cosine * game->camera_distance) >> 12);
    game->camera_target.x = player->position.x;
    game->camera_target.y = player->position.y - CAMERA_TARGET_HEIGHT;
    game->camera_target.z = player->position.z;
}

static void clamp_to_arena(AldVec3 *position) {
    position->x = ald_clamp(position->x, -ARENA_LIMIT, ARENA_LIMIT);
    position->y = 0;
    position->z = ald_clamp(position->z, -ARENA_LIMIT, ARENA_LIMIT);
}

static void set_status(AldGame *game, int32_t status, int32_t duration) {
    game->status = status;
    game->status_time = duration;
}

void game_reset(AldGame *game) {
    memset(game, 0, sizeof(*game));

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
    game->enemy.health = ENEMY_MAX_HEALTH;
    game->enemy.max_health = ENEMY_MAX_HEALTH;
    game->enemy.state = ALD_ACTOR_IDLE;
    game->enemy.cooldown = 45;

    game->camera_yaw = 0;
    game->camera_pitch = 0;
    game->camera_distance = CAMERA_DISTANCE;
    game->status = ALD_STATUS_NONE;
    update_camera_position(game);
}

void game_init(AldGame *game) {
    game_reset(game);
}

int32_t player_is_invulnerable(const AldGame *game) {
    const AldPlayer *player = &game->player;
    return player->state == ALD_ACTOR_ROLL &&
           player->state_time > 6 && player->state_time <= 20;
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

    /* Camera forward is +Z at yaw zero; right is +X at yaw zero. */
    *dx = (cosine * ix + sine * forward) >> 12;
    *dz = (-sine * ix + cosine * forward) >> 12;
}

static int32_t fixed_step(int32_t direction, int32_t magnitude) {
    int32_t product = direction * magnitude;
    if (product < 0) {
        return -((-product + 2048) >> 12);
    }
    return (product + 2048) >> 12;
}

static void start_roll(AldGame *game, const AldInput *input) {
    AldPlayer *player = &game->player;
    int32_t dx;
    int32_t dz;

    if (player->stamina < ROLL_COST) {
        return;
    }
    camera_movement(game, input, &dx, &dz);
    if (dx == 0 && dz == 0) {
        dx = -isin(game->camera_yaw);
        dz = -icos(game->camera_yaw);
    }
    ald_normalize_xz(&dx, &dz, ONE);
    if (dx == 0 && dz == 0) {
        return;
    }

    player->stamina -= ROLL_COST;
    player->stamina_delay = 45;
    player->state = ALD_ACTOR_ROLL;
    player->state_time = ROLL_DURATION;
    player->roll_x = dx;
    player->roll_z = dz;
    player->attack_hit = 0;
    game->player_moving = 1;
}

static void start_attack(AldGame *game) {
    AldPlayer *player = &game->player;
    if (player->stamina < ATTACK_COST) {
        return;
    }
    player->stamina -= ATTACK_COST;
    player->stamina_delay = 45;
    player->state = ALD_ACTOR_ATTACK;
    player->state_time = ATTACK_DURATION;
    player->attack_hit = 0;
}

static void damage_enemy(AldGame *game, int32_t amount) {
    AldEnemy *enemy = &game->enemy;
    enemy->health -= amount;
    if (enemy->health <= 0) {
        enemy->health = 0;
        enemy->state = ALD_ACTOR_DEAD;
        enemy->state_time = ENEMY_RESPAWN;
        set_status(game, ALD_STATUS_HIT, 45);
    } else {
        enemy->state = ALD_ACTOR_HURT;
        enemy->state_time = 14;
        set_status(game, ALD_STATUS_HIT, 24);
    }
}

static void sword_hit(AldGame *game) {
    AldPlayer *player = &game->player;
    AldEnemy *enemy = &game->enemy;
    int32_t dx = enemy->position.x - player->position.x;
    int32_t dz = enemy->position.z - player->position.z;
    int32_t distance_squared = dx * dx + dz * dz;
    int32_t facing_dot;

    if (enemy->state == ALD_ACTOR_DEAD || distance_squared > 130 * 130) {
        return;
    }
    facing_dot = (dx * isin(player->facing) + dz * icos(player->facing)) >> 12;
    if (facing_dot <= 0) {
        return;
    }

    player->attack_hit = 1;
    damage_enemy(game, 18);
}

static void damage_player(AldGame *game, int32_t amount) {
    AldPlayer *player = &game->player;
    if (player->state == ALD_ACTOR_DEAD) {
        return;
    }
    if (player_is_invulnerable(game)) {
        set_status(game, ALD_STATUS_DODGE, 30);
        return;
    }

    player->health -= amount;
    if (player->health <= 0) {
        player->health = 0;
        player->state = ALD_ACTOR_DEAD;
        player->state_time = ENEMY_RESPAWN;
        set_status(game, ALD_STATUS_DEAD, ENEMY_RESPAWN);
    } else {
        player->state = ALD_ACTOR_HURT;
        player->state_time = HURT_DURATION;
        set_status(game, ALD_STATUS_COUNTER, 30);
    }
}

static void update_player(AldGame *game, const AldInput *input) {
    AldPlayer *player = &game->player;

    if (player->stamina_delay > 0) {
        --player->stamina_delay;
    } else if (player->stamina < player->max_stamina) {
        ++player->stamina;
    }
    game->player_moving = 0;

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
        player->position.x += fixed_step(player->roll_x, ROLL_SPEED);
        player->position.z += fixed_step(player->roll_z, ROLL_SPEED);
        clamp_to_arena(&player->position);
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
        if (player->state_time == 18 && !player->attack_hit) {
            sword_hit(game);
        }
        if (player->state_time > 0) {
            --player->state_time;
        }
        if (player->state_time == 0) {
            player->state = ALD_ACTOR_IDLE;
        }
        return;
    }

    if (player->state == ALD_ACTOR_HURT) {
        if (player->state_time > 0) {
            --player->state_time;
        }
        if (player->state_time == 0) {
            player->state = ALD_ACTOR_IDLE;
        }
        return;
    }

    if (input->pressed & (PAD_CIRCLE | PAD_CROSS)) {
        start_roll(game, input);
        return;
    }
    if (input->pressed & PAD_SQUARE) {
        start_attack(game);
        return;
    }

    {
        int32_t dx;
        int32_t dz;
        camera_movement(game, input, &dx, &dz);
        if (dx != 0 || dz != 0) {
            ald_normalize_xz(&dx, &dz, PLAYER_SPEED);
            player->position.x += dx;
            player->position.z += dz;
            clamp_to_arena(&player->position);
            game->player_moving = 1;
            if (!game->lock_on) {
                int32_t desired = ald_atan2(dx, dz);
                player->facing = ald_angle_approach(player->facing, desired, 36);
            }
        }
    }
}

static void update_enemy(AldGame *game) {
    AldEnemy *enemy = &game->enemy;
    AldPlayer *player = &game->player;
    int32_t dx = player->position.x - enemy->position.x;
    int32_t dz = player->position.z - enemy->position.z;
    int32_t distance = ald_distance_xz(&player->position, &enemy->position);
    int32_t desired = ald_atan2(dx, dz);

    if (enemy->cooldown > 0) {
        --enemy->cooldown;
    }
    if (enemy->state != ALD_ACTOR_DEAD) {
        enemy->facing = ald_angle_approach(enemy->facing, desired, 24);
    }

    if (enemy->state == ALD_ACTOR_DEAD) {
        if (enemy->state_time > 0) {
            --enemy->state_time;
        }
        if (enemy->state_time == 0) {
            enemy->position.x = 0;
            enemy->position.y = 0;
            enemy->position.z = ENEMY_START_Z;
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
            if (distance <= 150) {
                damage_player(game, 12);
            } else {
                set_status(game, ALD_STATUS_NONE, 0);
            }
            enemy->state = ALD_ACTOR_RECOVER;
            enemy->state_time = ENEMY_RECOVER;
            enemy->cooldown = 90;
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

    if (distance > 105) {
        ald_normalize_xz(&dx, &dz, 1);
        enemy->position.x += dx;
        enemy->position.z += dz;
        clamp_to_arena(&enemy->position);
    } else if (distance <= 135 && enemy->cooldown == 0) {
        enemy->state = ALD_ACTOR_WINDUP;
        enemy->state_time = ENEMY_WINDUP;
        set_status(game, ALD_STATUS_COUNTER, ENEMY_WINDUP);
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

    /* Digital-pad orbit: hold L1 and use the direction buttons. */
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
        game->player.facing = ald_angle_approach(game->player.facing, desired, 30);
        game->lock_on = 1;
    } else {
        game->lock_on = 0;
    }
}

void game_update(AldGame *game, const AldInput *input) {
    if (input->pressed & PAD_START) {
        game_reset(game);
        return;
    }

    ++game->frame;
    if (game->status_time > 0) {
        --game->status_time;
    } else {
        game->status = ALD_STATUS_NONE;
    }

    update_camera_input(game, input);
    update_soft_lock(game, input);
    update_player(game, input);
    update_enemy(game);
    update_camera_position(game);
}
