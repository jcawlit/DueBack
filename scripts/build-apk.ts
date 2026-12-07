/**
 * Builds the release APK or Play Store AAB, having first worked out where Java
 * and the Android SDK actually are.
 *
 *   npm run apk                         # build arm64 APK, then publish
 *   npm run apk -- --debug              # a debug APK instead
 *   npm run apk -- --all-abis
 *   npm run apk -- --no-publish
 *   npm run apk -- --release-sign       # sign with the Play upload keystore
 *   npm run apk -- --release-sign --no-unlock   # clean public GitHub APK
 *   npm run aab                         # signed Play Store AAB (ARM32+ARM64)
 *   npm run aab -- --all-abis           # signed Play Store AAB (all 4 ABIs)
 *
 * This exists because three separate things about this machine are traps, and
 * each one cost time before it was understood.
 *
 * **`JAVA_HOME` and `ANDROID_HOME` are set, but not where a tool can see
 * them.** They are persisted in the Windows registry — user and machine
 * environment — and a shell started by an editor or another tool does not
 * inherit either. Gradle then reports "JAVA_HOME is not set", which is false
 * and sends you looking in the wrong place. So this reads the registry when
 * the environment is silent.
 *
 * **One of the JDKs on this machine is broken.** Android Studio ships a JDK at
 * `Android Studio/jbr`, and here its `lib/` holds only `modules` — no
 * `jvm.cfg` — so `java` fails with `could not open jvm.cfg` rather than
 * anything about being incomplete. A path having `bin/java.exe` is therefore
 * not enough to trust it, and every candidate is checked properly.
 *
 * **Two Android SDKs exist**, at `C:\Android` and under `%LOCALAPPDATA%`, with
 * different NDK and build-tools inside them. Picking the wrong one builds
 * something subtly different from the last build. The persisted
 * `ANDROID_HOME` is the one that counts, so it wins over any guess.
 *
 * It also always passes `-PreactNativeArchitectures`. Forgetting it builds all
 * four ABIs and a 119 MB APK, which is a trap of its own.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const WINDOWS = process.platform === 'win32';

/**
 * A persisted Windows environment variable, which the current process may not
 * have inherited. Null everywhere else, and null if `reg` says nothing useful.
 */
function fromRegistry(name: string): string | null {
  if (!WINDOWS) return null;
  const keys = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
  ];
  for (const key of keys) {
    try {
      const out = execFileSync('reg', ['query', key, '/v', name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      // "    JAVA_HOME    REG_SZ    C:\path\to\jdk"
      const match = out.match(new RegExp(`${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)`, 'i'));
      const value = match?.[1]?.trim();
      if (value) return expand(value);
    } catch {
      // Not in this key, or no `reg` at all. Try the next one.
    }
  }
  return null;
}

/** `REG_EXPAND_SZ` values keep their `%VARS%`, which mean nothing to `fs`. */
function expand(value: string): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole);
}

/**
 * The first candidate that passes `check`, with every rejection named.
 *
 * Reporting what was rejected and why is most of the point: the failure this
 * replaces was a valid-looking path that could not run, and a bare "not
 * found" would have been just as unhelpful as Gradle's own message.
 */
function resolve(
  what: string,
  envName: string,
  candidates: (string | null | undefined)[],
  check: (dir: string) => string | null,
): string {
  const rejected: string[] = [];
  for (const raw of candidates) {
    if (!raw) continue;
    // A trailing separator is harmless to `fs` and breaks Gradle's own
    // concatenation, so it goes before anything else sees it.
    const dir = path.normalize(raw.trim()).replace(/[\\/]+$/, '');
    if (rejected.some((r) => r.startsWith(dir))) continue;
    const complaint = check(dir);
    if (!complaint) return dir;
    rejected.push(`${dir} — ${complaint}`);
  }
  const detail = rejected.length ? `\n  tried:\n    ${rejected.join('\n    ')}` : '';
  throw new Error(`Could not find ${what}. Set ${envName} to it.${detail}`);
}

/** A JDK has to be able to start, not merely look like one. See the header. */
function checkJdk(dir: string): string | null {
  if (!fs.existsSync(dir)) return 'no such folder';
  const java = path.join(dir, 'bin', WINDOWS ? 'java.exe' : 'java');
  if (!fs.existsSync(java)) return 'no bin/java';
  // The Android Studio jbr on this machine gets this far and then cannot run.
  if (!fs.existsSync(path.join(dir, 'lib', 'jvm.cfg'))) {
    return 'incomplete JDK — lib/jvm.cfg is missing, so java will not start';
  }
  return null;
}

function checkSdk(dir: string): string | null {
  if (!fs.existsSync(dir)) return 'no such folder';
  if (!fs.existsSync(path.join(dir, 'platform-tools'))) return 'no platform-tools';
  return null;
}

const local = process.env.LOCALAPPDATA;
const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';

const javaHome = resolve(
  'a working JDK',
  'JAVA_HOME',
  [
    process.env.JAVA_HOME,
    fromRegistry('JAVA_HOME'),
    // Known good on this machine, and the usual places otherwise.
    path.join(programFiles, 'Microsoft', 'jdk-17.0.21.102-hotspot'),
    path.join(programFiles, 'Eclipse Adoptium', 'jdk-17'),
    // Last, deliberately: on this machine it is the broken one, and `checkJdk`
    // will say so rather than letting Gradle fail obscurely.
    path.join(programFiles, 'Android', 'Android Studio', 'jbr'),
  ],
  checkJdk,
);

const androidHome = resolve(
  'the Android SDK',
  'ANDROID_HOME',
  [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    fromRegistry('ANDROID_HOME'),
    fromRegistry('ANDROID_SDK_ROOT'),
    local ? path.join(local, 'Android', 'Sdk') : null,
    'C:\\Android',
  ],
  checkSdk,
);

type SigningCredentials = {
  storeFile: string;
  storePassword: string;
  keyAlias: string;
  keyPassword: string;
  source: string;
};

/** Parses simple KEY=VALUE lines from `.env.local` without printing anything. */
function readEnvLocal(): Record<string, string> {
  const file = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Loads Android upload keystore credentials from env/`.env.local` or EAS's
 * `credentials.json`. Never logs passwords.
 */
function loadReleaseSigning(): SigningCredentials {
  const envLocal = readEnvLocal();
  const readVar = (name: string) => process.env[name]?.trim() || envLocal[name]?.trim() || '';

  const envStore = readVar('DUEBACK_UPLOAD_STORE_FILE');
  if (envStore) {
    const storeFile = path.resolve(process.cwd(), envStore);
    const storePassword = readVar('DUEBACK_UPLOAD_STORE_PASSWORD');
    const keyAlias = readVar('DUEBACK_UPLOAD_KEY_ALIAS');
    const keyPassword = readVar('DUEBACK_UPLOAD_KEY_PASSWORD');
    if (!storePassword || !keyAlias || !keyPassword) {
      throw new Error(
        'Incomplete DUEBACK_UPLOAD_* signing variables. Set DUEBACK_UPLOAD_STORE_FILE, ' +
          'DUEBACK_UPLOAD_STORE_PASSWORD, DUEBACK_UPLOAD_KEY_ALIAS, and DUEBACK_UPLOAD_KEY_PASSWORD.',
      );
    }
    if (!fs.existsSync(storeFile)) {
      throw new Error(`Upload keystore not found at ${storeFile}`);
    }
    return { storeFile, storePassword, keyAlias, keyPassword, source: 'env/.env.local' };
  }

  const credsPath = path.join(process.cwd(), 'credentials.json');
  if (fs.existsSync(credsPath)) {
    const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as {
      android?: {
        keystore?: {
          keystorePath?: string;
          keystorePassword?: string;
          keyAlias?: string;
          keyPassword?: string;
        };
      };
    };
    const ks = parsed.android?.keystore;
    if (ks?.keystorePath && ks.keystorePassword && ks.keyAlias && ks.keyPassword) {
      const storeFile = path.resolve(process.cwd(), ks.keystorePath);
      if (!fs.existsSync(storeFile)) {
        throw new Error(`Keystore listed in credentials.json was not found at ${storeFile}`);
      }
      return {
        storeFile,
        storePassword: ks.keystorePassword,
        keyAlias: ks.keyAlias,
        keyPassword: ks.keyPassword,
        source: 'credentials.json',
      };
    }
  }

  throw new Error(
    'No Android release keystore found.\n' +
      'Download your existing EAS upload keystore once in a terminal:\n' +
      '  npx eas-cli@latest credentials -p android\n' +
      '  -> production -> Keystore -> Download credentials from EAS to credentials.json\n' +
      'Or set DUEBACK_UPLOAD_STORE_FILE / _STORE_PASSWORD / _KEY_ALIAS / _KEY_PASSWORD in .env.local.',
  );
}

const args = process.argv.slice(2);
const debug = args.includes('--debug');
const aab = args.includes('--aab');
const releaseSign = aab || args.includes('--release-sign');
const noUnlock = args.includes('--no-unlock');
const publish = !args.includes('--no-publish');
/**
 * Default ABIs: arm64-v8a for quick local phone APKs, ARM32+ARM64 for Play
 * Store AABs (covers real phones/tablets without compiling x86 emulators).
 */
const abis = args.includes('--all-abis')
  ? null
  : aab
    ? 'armeabi-v7a,arm64-v8a'
    : 'arm64-v8a';

if (aab && debug) {
  throw new Error('--aab cannot be combined with --debug.');
}

const signing = releaseSign ? loadReleaseSigning() : null;
if (signing) {
  const androidDir = path.resolve(process.cwd(), 'android') + path.sep;
  if (signing.storeFile.startsWith(androidDir)) {
    console.warn(
      `Warning: keystore is inside android/ (${signing.storeFile}). Move it outside android/ so \`expo prebuild --clean\` cannot delete it.\n`,
    );
  }
}

const task = aab ? ':app:bundleRelease' : debug ? ':app:assembleDebug' : ':app:assembleRelease';
const gradle = path.join(process.cwd(), 'android', WINDOWS ? 'gradlew.bat' : 'gradlew');

console.log(`JAVA_HOME    ${javaHome}`);
console.log(`ANDROID_HOME ${androidHome}`);
console.log(`gradle       ${task}${abis ? ` (${abis})` : ' (all ABIs)'}`);
console.log(
  `signing      ${signing ? `release (${signing.source}: ${path.basename(signing.storeFile)})` : 'debug fallback'}`,
);
if (noUnlock) console.log('unlock code  disabled (--no-unlock)');
console.log('');

const buildEnv: NodeJS.ProcessEnv = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  ...(signing
    ? {
        DUEBACK_UPLOAD_STORE_FILE: signing.storeFile,
        DUEBACK_UPLOAD_STORE_PASSWORD: signing.storePassword,
        DUEBACK_UPLOAD_KEY_ALIAS: signing.keyAlias,
        DUEBACK_UPLOAD_KEY_PASSWORD: signing.keyPassword,
      }
    : {}),
  ...(noUnlock ? { EXPO_PUBLIC_PRO_UNLOCK_CODE: '' } : {}),
};

try {
  execFileSync(
    // `gradlew.bat` is a batch file, and since the 2024 argument-injection fix
    // Node refuses to spawn one of those without a shell — it throws EINVAL
    // before the process starts. Quoted because a shell is now parsing it and
    // this path may contain spaces on someone else's machine.
    WINDOWS ? `"${gradle}"` : gradle,
    [task, ...(abis ? [`-PreactNativeArchitectures=${abis}`] : [])],
    {
      cwd: path.join(process.cwd(), 'android'),
      stdio: 'inherit',
      shell: WINDOWS,
      env: buildEnv,
    },
  );
} catch (err) {
  /*
   * Only silent when Gradle itself failed — it has printed the reason at
   * length and repeating it buries it. A spawn that never started has a
   * `status` of null and has printed nothing at all, and swallowing that is
   * how this script first appeared to succeed while building nothing.
   */
  const { status, message } = err as { status?: number | null; message?: string };
  if (status === null || status === undefined) {
    console.error(`\nCould not run ${gradle}\n  ${message ?? 'no reason given'}`);
  }
  process.exit(typeof status === 'number' ? status : 1);
}

if (aab) {
  const builtAab = path.join(
    process.cwd(),
    'android',
    'app',
    'build',
    'outputs',
    'bundle',
    'release',
    'app-release.aab',
  );
  if (!fs.existsSync(builtAab)) {
    console.error(`\nExpected AAB at ${builtAab}, but it was not found.`);
    process.exit(1);
  }
  const destAab = path.join(process.cwd(), 'dueback.aab');
  fs.copyFileSync(builtAab, destAab);
  const mb = (fs.statSync(destAab).size / 1024 / 1024).toFixed(1);
  console.log(`\ndueback.aab  ${mb} MB (${destAab})`);
  process.exit(0);
}

if (!publish) process.exit(0);
if (debug) {
  // `publish-apk.ts` only knows about the release output, and a debug build is
  // something you are running on this machine anyway.
  console.log('\nDebug build — not published.');
  process.exit(0);
}

console.log('');
execFileSync(process.execPath, [
  '--experimental-strip-types',
  '--no-warnings',
  path.join('scripts', 'publish-apk.ts'),
], { stdio: 'inherit' });
