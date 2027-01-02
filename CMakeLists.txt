cmake_minimum_required(VERSION 3.21)

project(
    alderich-psx
    LANGUAGES    C CXX ASM
    VERSION      0.1.0
    DESCRIPTION  "Alderich - PSX 3D Action RPG"
)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_CXX_STANDARD 17)

file(GLOB_RECURSE SOURCES CONFIGURE_DEPENDS
    "src/*.c"
    "src/*.cpp"
    "src/*.s"
)
file(GLOB ALDERICH_LORE_INPUTS CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/data/*.json"
)
file(GLOB ALDERICH_UPSTREAM_INPUTS CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/data/upstream/*.json"
)

# Generate a build-tree copy for the compiler.  The checked-in header under
# src/generated is also kept so the source remains inspectable without Python.
find_program(ALDERICH_PYTHON3 NAMES python3)
set(ALDERICH_LORE_BUILD_HEADER "${CMAKE_CURRENT_BINARY_DIR}/generated/lore_data.h")
if(ALDERICH_PYTHON3)
    add_custom_command(
        OUTPUT "${ALDERICH_LORE_BUILD_HEADER}"
        COMMAND "${ALDERICH_PYTHON3}"
                "${CMAKE_CURRENT_SOURCE_DIR}/tools/json_to_c.py"
                --data-dir "${CMAKE_CURRENT_SOURCE_DIR}/data"
                --output "${ALDERICH_LORE_BUILD_HEADER}"
        DEPENDS
            "${CMAKE_CURRENT_SOURCE_DIR}/tools/json_to_c.py"
            ${ALDERICH_LORE_INPUTS}
        COMMENT "Compiling Alderich lore into fixed-size C records"
        VERBATIM
    )
    add_custom_target(alderich_lore_data DEPENDS "${ALDERICH_LORE_BUILD_HEADER}")
else()
    message(WARNING "Python 3 not found; using the checked-in lore header")
endif()

# Compiles the canonical upstream world snapshot (data/upstream/*.json) into
# fixed-size settlement/landmark/ruin lookup tables.
set(ALDERICH_WORLD_BUILD_HEADER "${CMAKE_CURRENT_BINARY_DIR}/generated/world_atlas_data.h")
if(ALDERICH_PYTHON3)
    add_custom_command(
        OUTPUT "${ALDERICH_WORLD_BUILD_HEADER}"
        COMMAND "${ALDERICH_PYTHON3}"
                "${CMAKE_CURRENT_SOURCE_DIR}/tools/sync_alderich.py"
                compile
                --data-dir "${CMAKE_CURRENT_SOURCE_DIR}/data/upstream"
                --output "${ALDERICH_WORLD_BUILD_HEADER}"
        DEPENDS
            "${CMAKE_CURRENT_SOURCE_DIR}/tools/sync_alderich.py"
            ${ALDERICH_UPSTREAM_INPUTS}
        COMMENT "Compiling canonical Alderich world atlas into C tables"
        VERBATIM
    )
    add_custom_target(alderich_world_data DEPENDS "${ALDERICH_WORLD_BUILD_HEADER}")
else()
    message(WARNING "Python 3 not found; using the checked-in world atlas header")
endif()

# Generates alderich.exe (bootable directly in PCSX-Redux).
psn00bsdk_add_executable(alderich STATIC ${SOURCES})
if(ALDERICH_PYTHON3)
    add_dependencies(alderich alderich_lore_data alderich_world_data)
endif()

target_include_directories(alderich PRIVATE
    "${CMAKE_CURRENT_BINARY_DIR}/generated"
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/generated"
)

# Packages alderich.exe and assets into alderich.bin + alderich.cue.
psn00bsdk_add_cd_image(
    alderich_iso
    alderich
    iso.xml
    DEPENDS alderich system.cnf
)
