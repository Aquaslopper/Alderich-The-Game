#ifndef ALDERICH_GAME_H
#define ALDERICH_GAME_H

#include <stdint.h>
#include "ald_math.h"
#include "input.h"

/* Timings, in frames at 60 Hz.  Shared with the renderer so animation and
 * gameplay cannot drift apart.  state_time counts DOWN to zero. */
#define ALD_ATTACK_DURATION 24
#define ALD_ATTACK_HIT_FRAME 15     /* state_time on which the sword connects */
#define ALD_ROLL_DURATION 24
#define ALD_ROLL_IFRAME_FIRST 20    /* invulnerable while LAST < state_time <= FIRST */
#define ALD_ROLL_IFRAME_LAST 6
#define ALD_GUARD_RECOIL 8
#define ALD_ENEMY_WINDUP 36
#define ALD_ENEMY_RECOVER 30
#define ALD_ENEMY_RESPAWN 240
#define ALD_HITSTOP_FRAMES 3

/* One walk pose per 40 world units of XZ travel (ALD_FX(40) in 1.12).  The
 * ground speed is deliberately unchanged -- PLAYER_SPEED is still 9216, i.e.
 * 2.25 units per frame -- so the legs now advance a pose only every ~18
 * frames: a heavy, deliberate gothic stride instead of a fast-forwarded
 * shuffle.  The full 4-pose ping-pong cycle therefore takes ~71 frames (about
 * 1.2 s), two footfalls.  The Hollow Sentinel marches on the same constant
 * (1.25 units/frame -> one pose every 32 frames), so hero and foe keep the
 * same cadence-to-distance relationship.
 *
 * ALD_STRIDE_STEP is a compile-time constant, so walk_distance /
 * ALD_STRIDE_STEP is strength-reduced by the compiler to a multiply-high: no
 * MIPS DIV instruction is emitted anywhere in the actor update or draw. */
#define ALD_STRIDE_STEP ALD_FX(40)

/* Dodge-roll somersault rate: the billboard spins a full turn (4096) over
 * ALD_ROLL_DURATION frames, in 1.12 units per frame.  171 * 24 = 4104, a 0.2%
 * overshoot past a clean 360 degrees. */
#define ALD_ROLL_SPIN_PER_FRAME 171

typedef enum {
    ALD_ACTOR_IDLE = 0,
    ALD_ACTOR_ATTACK,
    ALD_ACTOR_ROLL,
    ALD_ACTOR_HURT,
    ALD_ACTOR_DEAD,
    ALD_ACTOR_WINDUP,
    ALD_ACTOR_RECOVER,
    ALD_ACTOR_GUARD
} AldActorState;

typedef enum {
    ALD_STATUS_NONE = 0,
    ALD_STATUS_HIT,
    ALD_STATUS_DODGE,
    ALD_STATUS_COUNTER,
    ALD_STATUS_DEAD,
    ALD_STATUS_GUARD,
    ALD_STATUS_VICTORY
} AldStatus;

typedef struct {
    AldVec3 position;           /* 1.19.12 */
    int32_t facing;             /* 4096 = full turn, 0 = +Z */
    int32_t health;
    int32_t max_health;
    int32_t stamina;
    int32_t max_stamina;
    int32_t state;
    int32_t state_time;
    int32_t stamina_delay;
    int32_t attack_hit;
    int32_t roll_x;             /* unit direction, 1.12 */
    int32_t roll_z;
    int32_t knock_x;            /* knockback velocity, 1.19.12 per frame */
    int32_t knock_z;
    int32_t walk_distance;      /* accumulated XZ distance, 1.19.12 */
} AldPlayer;

typedef struct {
    AldVec3 position;           /* 1.19.12 */
    int32_t facing;
    int32_t health;
    int32_t max_health;
    int32_t state;
    int32_t state_time;
    int32_t cooldown;
    int32_t knock_x;
    int32_t knock_z;
    int32_t walk_distance;      /* accumulated XZ distance, 1.19.12 */
} AldEnemy;

typedef struct {
    AldPlayer player;
    AldEnemy enemy;
    AldVec3 camera_eye;         /* 1.19.12 */
    AldVec3 camera_target;
    int32_t camera_yaw;
    int32_t camera_pitch;       /* whole units of extra eye height */
    int32_t camera_distance;    /* whole units behind the player */
    uint32_t frame;
    int32_t lock_on;
    int32_t player_moving;
    int32_t status;
    int32_t status_time;
    int32_t status_total;
    int32_t hitstop;            /* frames of freeze left after a sword hit */
    uint16_t buffered_pressed;  /* presses made during a hit-stop freeze */
    int32_t zone;               /* ALD_ZONE_* from overworld.h */
    int32_t map_open;           /* overworld: START map overlay visible */
} AldGame;

void game_init(AldGame *game);
void game_reset(AldGame *game);
void game_update(AldGame *game, const AldInput *input);
int32_t player_is_invulnerable(const AldGame *game);

#endif /* ALDERICH_GAME_H */
