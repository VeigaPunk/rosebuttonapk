#!/usr/bin/env bash
# Builds the Kotlin side for iPhones and for the simulator into build/RosebuttonKit.xcframework, and copies the pages
# into build/assets.  Needs a Mac with Xcode and a JDK.
set -euo pipefail
cd "$(dirname "$0")/.."
bash ../gradlew -p . :kit:linkReleaseFrameworkIosArm64 :kit:linkDebugFrameworkIosSimulatorArm64 --console=plain
mkdir -p build
rm -rf build/RosebuttonKit.xcframework
xcodebuild -create-xcframework -framework kit/build/bin/iosArm64/releaseFramework/RosebuttonKit.framework \
  -framework kit/build/bin/iosSimulatorArm64/debugFramework/RosebuttonKit.framework -output build/RosebuttonKit.xcframework
python3 tools/assets.py build/assets
