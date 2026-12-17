End-to-end test of the Kotlin relay (modules/tvnet/.../relay) over real HTTP sockets, on the JVM.
Run from the mobile/ folder (needs the generated android/ folder for its Gradle wrapper, i.e. after `npx expo prebuild`):

    ./android/gradlew -p tools/relay-jvm run --no-daemon -q
