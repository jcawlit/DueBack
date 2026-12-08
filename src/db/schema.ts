/**
 * The database. Every per-book fact lives here and nowhere else — cover path,
 * USB location, parts, chapters, local copy state and playback progress are all
 * columns, so there is never a second place to reconcile.
 */

import * as SQLite from 'expo-sqlite';
import { migrate } from './migrations';
import { newUuid } from '@/lib/library/ids';

export const DB_NAME = 'dueback.db';

/**
 * The in-flight open, memoised as a *promise* rather than a handle.
 *
 * Callers routinely ask for the database concurrently. Caching the resolved
 * handle lets every one of those see `null`, open its own connection and run
 * the migration — which SQLite answers with a null-pointer failure.
 */
let opening: Promise<SQLite.SQLiteDatabase> | null = null;

/** Opens the database, creating or migrating the schema on first use. */
export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!opening) {
    opening = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      // Without a busy timeout a locked database fails on the spot rather than
      // waiting its turn. `withExclusiveTransactionAsync` runs on its own
      // connection, so the moment two writers overlap — a scan indexing books
      // while a check-out records where it put the files — one of them was
      // dying with "database is locked" instead of pausing for a few
      // milliseconds.
      await db.execAsync('PRAGMA busy_timeout = 8000');
      try { await migrate(db); } catch (error) { await db.closeAsync(); throw error; }
      return db;
    })().catch((err) => {
      // A failed open must not be cached, or the app can never recover.
      opening = null;
      throw err;
    });
  }
  return opening;
}

/** For tests and "forget this library" — drops the connection. */
export async function closeDb() {
  const current = opening;
  opening = null;
  if (!current) return;
  const db = await current.catch(() => null);
  await db?.closeAsync();
}

/**
 * This library's identity, minted on first use.
 *
 * Kept in settings rather than derived from the root's URI, because the URI
 * is exactly the thing that changes when a drive is remounted or re-picked.
 */
export async function ensureLibraryId(): Promise<string> {
  const existing = await getSetting(SETTING_KEYS.libraryId);
  if (existing) return existing;
  const id = newUuid();
  await setSetting(SETTING_KEYS.libraryId, id);
  return id;
}

/** Adopts a library id found on a drive, so both sides agree who it is. */
export async function adoptLibraryId(id: string): Promise<void> {
  await setSetting(SETTING_KEYS.libraryId, id);
}

/**
 * This phone, for settling which of two writers was later.
 *
 * Lives here, with the other settings, so that neither `books.ts` nor
 * `identity.ts` has to import the other to stamp a record.
 */
export async function ensureDeviceId(): Promise<string> {
  const existing = await getSetting(SETTING_KEYS.deviceId);
  if (existing) return existing;
  const id = newUuid();
  await setSetting(SETTING_KEYS.deviceId, id);
  return id;
}

/** Simple key/value settings: library root, budget, last scan time. */
export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string | null }>(
    'SELECT value FROM settings WHERE key = ?',
    key,
  );
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string | null) {
  const db = await getDb();
  await db.runAsync(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

export const SETTING_KEYS = {
  libraryRootUri: 'library.root.uri',
  libraryRootName: 'library.root.name',
  lastSeenAt: 'library.lastSeenAt',
  lastScanAt: 'library.lastScanAt',
  budgetBytes: 'bag.budgetBytes',
  /** The book to reopen on launch, so the app comes back where it was left. */
  lastBookId: 'player.lastBookId',
  /**
   * What this phone is entitled to: `pro`, `granted`, `free`, or absent.
   *
   * Cached so that being offline cannot take a purchase away — see
   * `src/store/pro.ts`. Absent means nobody has asked a store yet, which is
   * every install until billing is wired.
   */
  entitlement: 'pro.entitlement',
  /** The chosen colour scheme. */
  themeId: 'ui.themeId',
  /** Whether the "hold a book to check it out" hint has been put away. */
  checkoutHintDone: 'library.checkoutHintDone',
  /** Whether the "tap top right to switch libraries" hint has been seen. */
  sourceSwitchHintDone: 'library.sourceSwitchHintDone',
  /**
   * Whether the docked player is shut down to its play button.
   *
   * A preference, not screen state: somebody who pushed the bar out of the
   * way to see a shelf did not mean "until I next open the app".
   */
  miniPlayerCollapsed: 'player.miniCollapsed',
  /** Whether the Library's checked-out tray is shut down to its header. */
  trayCollapsed: 'library.trayCollapsed',
  /** This library's identity, which outlives the path it is reached through. */
  libraryId: 'library.id',
  /** This phone, for deciding who wrote a record when two devices disagree. */
  deviceId: 'device.id',
  /** Whether reading data is copied to the drive. */
  backupEnabled: 'backup.enabled',
  /** When the drive last took a complete copy. */
  backupAt: 'backup.at',
  /**
   * Which configured source the Library is showing. Absent, or the string
   * 'usb', means the drive — which is the default and stays the default.
   */
  activeSourceId: 'library.activeSourceId',
} as const;

/**
 * Retries a write that lost a race for the database.
 *
 * `withExclusiveTransactionAsync` runs on a connection of its own — the
 * expo-sqlite docs say outright that while one is open, "the other async write
 * queries will abort with `database is locked`". `PRAGMA busy_timeout` is set
 * per connection, so the one on ours does not cover the transaction's.
 *
 * Everything here is short, so waiting and trying again is the whole answer.
 * Only a lock is retried: a constraint failure would fail the same way for
 * ever.
 */
const LOCK_BACKOFF_MS = [80, 200, 400, 800, 1600, 3000];

function isLockedError(err: unknown): boolean {
  return /database is locked|SQLITE_BUSY/i.test((err as Error)?.message ?? '');
}

export async function withLockRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      if (!isLockedError(err) || attempt >= LOCK_BACKOFF_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, LOCK_BACKOFF_MS[attempt]));
    }
  }
}
