#ifndef ALDERICH_LORE_H
#define ALDERICH_LORE_H

const char *alderich_lore_town_name(const char *id);
const char *alderich_lore_monster_name(const char *id);
/* Like alderich_lore_monster_name, but returns fallback when id is unknown. */
const char *alderich_lore_monster_name_or(const char *id, const char *fallback);
const char *alderich_lore_hero_name(const char *id);
const char *alderich_lore_artifact_name(const char *id);
const char *alderich_lore_faction_name(const char *id);

#endif /* ALDERICH_LORE_H */
