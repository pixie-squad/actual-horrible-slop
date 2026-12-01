cmake_minimum_required(VERSION 3.19)
project(nt-luau-lsp LANGUAGES CXX)

set(LSP_WERROR OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_CLI OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_TESTS OFF CACHE BOOL "" FORCE)

# Luau throws for every syntax and type-check bailout: native wasm exceptions, everywhere.
# (and <cmath> for a source of Luau's that uses std::abs without it)
add_compile_options(-fwasm-exceptions "SHELL:-include cmath")
add_link_options(-fwasm-exceptions)

add_subdirectory(${LLS_DIR} lls)

# errno, used there without its header.
set_source_files_properties(${LLS_DIR}/src/LuauFileUtils.cpp TARGET_DIRECTORY Luau.LanguageServer PROPERTIES COMPILE_FLAGS "-include cerrno")

# Thread.hpp without a thread (shim/), ahead of luau-lsp's own.
target_include_directories(Luau.LanguageServer BEFORE PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/shim)

add_executable(nt-luau-lsp web.cpp)
target_compile_features(nt-luau-lsp PRIVATE cxx_std_17)
target_link_libraries(nt-luau-lsp PRIVATE Luau.LanguageServer Luau.Analysis Luau.Ast)
target_link_options(nt-luau-lsp PRIVATE
    -sMODULARIZE=1
    -sEXPORT_NAME=NTLuauLsp
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=1
    -sINITIAL_MEMORY=67108864
    -sSTACK_SIZE=8388608
    -sFORCE_FILESYSTEM=1
    -sEXPORTED_FUNCTIONS=_nt_start,_nt_message,_malloc,_free
    -sEXPORTED_RUNTIME_METHODS=FS,ccall,cwrap,stringToUTF8,lengthBytesUTF8,HEAPU8
)
