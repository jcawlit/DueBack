/**
 * Wires optional local release signing into `android/app/build.gradle`.
 *
 * When `DUEBACK_UPLOAD_STORE_FILE` (plus its password and alias env vars) is
 * set in the environment — which `scripts/build-apk.ts` supplies from
 * `credentials.json` or `.env.local` for `--aab` / `--release-sign` builds —
 * `buildTypes.release` signs with the real Play upload keystore instead of
 * `debug.keystore`.
 *
 * When those env vars are absent, release builds keep falling back to
 * `signingConfigs.debug`, so ordinary local dev APKs and fresh clones keep
 * working without any keystore setup. No secrets ever enter `android/`.
 */

const { withAppBuildGradle } = require('expo/config-plugins');

const SIGNING_MARKER = 'DUEBACK_UPLOAD_STORE_FILE';

const RELEASE_SIGNING_CONFIG = `        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
        release {
            if (System.getenv("DUEBACK_UPLOAD_STORE_FILE")) {
                storeFile file(System.getenv("DUEBACK_UPLOAD_STORE_FILE"))
                storePassword System.getenv("DUEBACK_UPLOAD_STORE_PASSWORD")
                keyAlias System.getenv("DUEBACK_UPLOAD_KEY_ALIAS")
                keyPassword System.getenv("DUEBACK_UPLOAD_KEY_PASSWORD")
            }
        }`;

const DEBUG_SIGNING_CONFIG = `        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }`;

const RELEASE_SIGNING_ASSIGNMENT =
  '            signingConfig = System.getenv("DUEBACK_UPLOAD_STORE_FILE") ? signingConfigs.release : signingConfigs.debug';

/** @type {import('expo/config-plugins').ConfigPlugin} */
const withReleaseSigning = (config) =>
  withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (contents.includes(SIGNING_MARKER)) {
      return modConfig;
    }

    if (!contents.includes(DEBUG_SIGNING_CONFIG)) {
      throw new Error(
        '[withReleaseSigning] Could not find expected debug signingConfigs block in android/app/build.gradle.',
      );
    }
    contents = contents.replace(DEBUG_SIGNING_CONFIG, RELEASE_SIGNING_CONFIG);

    const releaseBlockPattern =
      /(buildTypes\s*\{[\s\S]*?\n\s*release\s*\{[\s\S]*?)(\n\s*signingConfig\s*=?\s*signingConfigs\.debug)/;
    if (!releaseBlockPattern.test(contents)) {
      throw new Error(
        '[withReleaseSigning] Could not find buildTypes.release signingConfig assignment in android/app/build.gradle.',
      );
    }
    contents = contents.replace(releaseBlockPattern, `$1\n${RELEASE_SIGNING_ASSIGNMENT}`);

    modConfig.modResults.contents = contents;
    return modConfig;
  });

module.exports = withReleaseSigning;
