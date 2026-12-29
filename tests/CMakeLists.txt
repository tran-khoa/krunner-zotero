find_package(Qt6 ${QT_MIN_VERSION} CONFIG REQUIRED COMPONENTS Test)
find_package(Threads REQUIRED)
include(ECMAddTests)

ecm_add_test(indextest.cpp LINK_LIBRARIES index_static Qt6::Test Threads::Threads)
ecm_add_test(runnertest.cpp LINK_LIBRARIES krunner_zotero_static Qt6::Test)

foreach (test_target indextest runnertest)
    target_include_directories(${test_target} PRIVATE "${CMAKE_SOURCE_DIR}/src")
    # A timezone ahead of UTC, Zotero stores its timestamps in UTC
    set_tests_properties(${test_target} PROPERTIES ENVIRONMENT "TZ=Europe/Berlin;QT_QPA_PLATFORM=offscreen")
endforeach ()
