/**
 * Gives Gradle enough Metaspace and heap to compile Kotlin + KSP + lintVital
 * alongside `expo-audio` built from source and `expo-updates`.
 *
 * Expo's template sets `-Xmx2048m -XX:MaxMetaspaceSize=512m`, which fails with
 * `java.lang.OutOfMemoryError: Metaspace` in `:expo-updates:kspReleaseKotlin`
 * and `:expo-modules-core:lintVitalAnalyzeRelease`.
 */

const { withGradleProperties } = require('expo/config-plugins');

const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=1024m';

/** @type {import('expo/config-plugins').ConfigPlugin} */
const withGradleMemory = (config) =>
  withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    const existing = props.find(
      (item) => item.type === 'property' && item.key === 'org.gradle.jvmargs',
    );
    if (existing) {
      existing.value = JVM_ARGS;
    } else {
      props.push({ type: 'property', key: 'org.gradle.jvmargs', value: JVM_ARGS });
    }
    return modConfig;
  });

module.exports = withGradleMemory;
