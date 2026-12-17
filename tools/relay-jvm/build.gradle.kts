plugins {
  kotlin("jvm") version "2.3.21"
  application
}
repositories { mavenCentral() }
sourceSets {
  main {
    // the REAL relay sources from the app (pure Kotlin, no Android classes)
    kotlin.srcDir("../../modules/tvnet/android/src/main/java/expo/modules/tvnet/relay")
  }
}
application { mainClass.set("RelayTestKt") }
