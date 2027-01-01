#ifndef ALDERICH_GAME_H
#define ALDERICH_GAME_H

#include <stdint.h>
#include "math.h"
#include "input.h"

typedef enum {
    ALD_ACTOR_IDLE = 0,
    ALD_ACTOR_ATTACK,
    ALD_ACTOR_ROLL,
    ALD_ACTOR_HURT,
    ALD_ACTOR_DEAD,
    ALD_ACTOR_WINDUP,
    ALD_ACTOR_RECOVER
} AldActorState;

typedef enum {
    ALD_STATUS_NONE = 0,
    ALD_STATUS_HIT,
    ALD_STATUS_DODGE,
    ALD_STATUS_COUNTER,
    ALD_STATUS_DEAD
} AldStatus;

typedef struct {
    AldVec3 position;
    int32_t facing;
    int32_t health;
    int32_t max_health;
    int32_t stamina;
    int32_t max_stamina;
    int32_t state;
    int32_t state_time;
    int32_t stamina_delay;
    int32_t attack_hit;
    int32_t roll_x;
    int32_t roll_z;
} AldPlayer;

typedef struct {
    AldVec3 position;
    int32_t facing;
    int32_t health;
    int32_t max_health;
    int32_t state;
    int32_t state_time;
    int32_t cooldown;
} AldEnemy;

typedef struct {
    AldPlayer player;
    AldEnemy enemy;
    AldVec3 camera_eye;
    AldVec3 camera_target;
    int32_t camera_yaw;
    int32_t camera_pitch;
    int32_t camera_distance;
    uint32_t frame;
    int32_t lock_on;
    int32_t player_moving;
    int32_t status;
    int32_t status_time;
} AldGame;

void game_init(AldGame *game);
void game_reset(AldGame *game);
void game_update(AldGame *game, const AldInput *input);
int32_t player_is_invulnerable(const AldGame *game);

#endif /* ALDERICH_GAME_H */
