cmake_minimum_required(VERSION 3.25)
project(ArconteBar VERSION 1.0.2 LANGUAGES C CXX RC)
# Match MSVC's UTF-8 diagnostics so Ninja records included headers correctly.
if(CMAKE_CXX_CL_SHOWINCLUDES_PREFIX MATCHES "^Nota:")
  set(CMAKE_CXX_CL_SHOWINCLUDES_PREFIX "Nota: inclusión del archivo: ")
  set(CMAKE_CL_SHOWINCLUDES_PREFIX "Nota: inclusión del archivo: ")
endif()
add_compile_options(
  "$<$<COMPILE_LANGUAGE:CXX>:/utf-8>"
  "$<$<AND:$<OR:$<COMPILE_LANGUAGE:C>,$<COMPILE_LANGUAGE:CXX>>,$<CONFIG:Release>>:/DNDEBUG>"
  "$<$<OR:$<COMPILE_LANGUAGE:C>,$<COMPILE_LANGUAGE:CXX>>:/experimental:deterministic>"
)
file(TO_NATIVE_PATH "${CMAKE_CURRENT_SOURCE_DIR}" ARCONTE_BAR_SRC_NATIVE)
file(TO_NATIVE_PATH "${CMAKE_CURRENT_BINARY_DIR}" ARCONTE_BAR_BIN_NATIVE)
add_compile_options(
  "$<$<OR:$<COMPILE_LANGUAGE:C>,$<COMPILE_LANGUAGE:CXX>>:/pathmap:${ARCONTE_BAR_SRC_NATIVE}=arconte-bar>"
  "$<$<OR:$<COMPILE_LANGUAGE:C>,$<COMPILE_LANGUAGE:CXX>>:/pathmap:${CMAKE_CURRENT_SOURCE_DIR}=arconte-bar>"
  "$<$<OR:$<COMPILE_LANGUAGE:C>,$<COMPILE_LANGUAGE:CXX>>:/pathmap:${ARCONTE_BAR_BIN_NATIVE}=arconte-bar/build>"
  "$<$<OR:$<COMPILE_LANGUAGE:C>,$<COMPILE_LANGUAGE:CXX>>:/pathmap:${CMAKE_CURRENT_BINARY_DIR}=arconte-bar/build>"
)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_SCAN_FOR_MODULES OFF)
include(FetchContent)
set(JSON_BuildTests OFF CACHE BOOL "" FORCE)
FetchContent_Declare(json URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa)
set(ZXING_READERS ON CACHE BOOL "" FORCE)
set(ZXING_WRITERS ON CACHE BOOL "" FORCE)
set(ZXING_EXAMPLES OFF CACHE BOOL "" FORCE)
set(ZXING_BLACKBOX_TESTS OFF CACHE BOOL "" FORCE)
set(ZXING_UNIT_TESTS OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(zxing URL https://github.com/zxing-cpp/zxing-cpp/archive/refs/tags/v2.3.0.tar.gz URL_HASH SHA256=64e4139103fdbc57752698ee15b5f0b0f7af9a0331ecbdc492047e0772c417ba)
FetchContent_MakeAvailable(json zxing)
# Native iCalendar recurrence/timezone engine; no web runtime or background process.
set(STATIC_ONLY ON CACHE BOOL "" FORCE)
set(WITH_CXX_BINDINGS OFF CACHE BOOL "" FORCE)
set(ICAL_GLIB OFF CACHE BOOL "" FORCE)
set(ICAL_BUILD_DOCS OFF CACHE BOOL "" FORCE)
set(LIBICAL_BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(LIBICAL_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(CMAKE_DISABLE_FIND_PACKAGE_ICU ON CACHE BOOL "" FORCE)
if(EXISTS "C:/Program Files/Git/usr/bin/perl.exe" AND NOT PERL_EXECUTABLE)
  set(PERL_EXECUTABLE "C:/Program Files/Git/usr/bin/perl.exe" CACHE FILEPATH "Perl for libical code generation")
endif()
FetchContent_Declare(libical URL https://github.com/libical/libical/archive/refs/tags/v3.0.20.tar.gz URL_HASH SHA256=e73de92f5a6ce84c1b00306446b290a2b08cdf0a80988eca0a2c9d5c3510b4c2)
FetchContent_MakeAvailable(libical)
# build.ps1 genera esta copia con los textos en los dos idiomas.
set(ARCONTE_BAR_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/build/src")
add_executable(ArconteBar WIN32 app.rc ${ARCONTE_BAR_SOURCES}/main.cpp ${ARCONTE_BAR_SOURCES}/core.cpp ${ARCONTE_BAR_SOURCES}/platform.cpp ${ARCONTE_BAR_SOURCES}/tools.cpp ${ARCONTE_BAR_SOURCES}/panels.cpp ${ARCONTE_BAR_SOURCES}/visuals.cpp ${ARCONTE_BAR_SOURCES}/usage.cpp ${ARCONTE_BAR_SOURCES}/calendar.cpp ${ARCONTE_BAR_SOURCES}/hub-client.cpp ${ARCONTE_BAR_SOURCES}/desktop-inbox.cpp)
target_include_directories(ArconteBar PRIVATE "${libical_BINARY_DIR}/src" "${libical_SOURCE_DIR}/src/libical")
add_dependencies(ArconteBar ical-header)
target_compile_definitions(ArconteBar PRIVATE LIBICAL_ICAL_STATIC_DEFINE NDEBUG UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00)
target_link_libraries(ArconteBar PRIVATE ical nlohmann_json::nlohmann_json ZXing::ZXing user32 gdi32 shell32 shlwapi comctl32 ole32 oleaut32 uuid dwmapi d2d1 dwrite windowscodecs windowsapp runtimeobject winsqlite3 pdh iphlpapi dxgi psapi winhttp crypt32 bcrypt ws2_32 propsys uxtheme comdlg32 advapi32)
target_compile_options(ArconteBar PRIVATE /utf-8 /W3 /permissive- /EHsc /bigobj /GS /guard:cf)
target_link_options(ArconteBar PRIVATE /MANIFEST:EMBED /MANIFESTINPUT:${CMAKE_CURRENT_SOURCE_DIR}/app.manifest /DYNAMICBASE /NXCOMPAT /HIGHENTROPYVA /GUARD:CF /CETCOMPAT /Brepro)
set_target_properties(ArconteBar PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_SOURCE_DIR}/bin")
add_custom_command(TARGET ArconteBar POST_BUILD COMMAND ${CMAKE_COMMAND} -E copy_directory "${libical_SOURCE_DIR}/zoneinfo" "$<TARGET_FILE_DIR:ArconteBar>/zoneinfo")
enable_testing()
add_test(NAME core-self-test COMMAND ArconteBar --self-test)
add_executable(codex-process-test tests/codex-process.cpp)
target_compile_definitions(codex-process-test PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00)
target_compile_options(codex-process-test PRIVATE /utf-8 /W3 /EHsc)
add_test(NAME codex-child-isolation COMMAND codex-process-test)
