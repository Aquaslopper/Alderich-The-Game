cmake_minimum_required(VERSION 3.21)

project(
    alderich-psx
    LANGUAGES    C CXX ASM
    VERSION      0.1.0
    DESCRIPTION  "Alderich - PSX 3D Action RPG"
)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

file(GLOB_RECURSE SOURCES
    "src/*.c"
    "src/*.cpp"
    "src/*.s"
)

# Generates alderich.exe (bootable directly in PCSX-Redux)
psn00bsdk_add_executable(alderich STATIC ${SOURCES})

target_include_directories(alderich PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CMAKE_CURRENT_SOURCE_DIR}/src/generated
)

# Packages alderich.exe and assets into alderich.bin + alderich.cue
psn00bsdk_add_cd_image(
    alderich_iso
    alderich
    iso.xml
    DEPENDS alderich
)
