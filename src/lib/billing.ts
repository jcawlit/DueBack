/**
 * The only file that talks to Google Play.
 *
 * Everything above this knows about entitlements; everything below is
 * `expo-iap`. The split is deliberate — the rules that decide what an
 * entitlement becomes are pure and tested in Node (`src/lib/pro.ts`,
 * `src/lib/billing-rules.ts`), and this file is the thin, untestable part
 * that cannot run anywhere but a phone that installed the app from Play.
 *
 * ## Why none of this can be tested here
 *
 * Google refuses billing to an app it did not install. A release APK copied
 * onto the phone over the network — which is how this app is developed —
 * gets `initConnection` success and then nothing to buy, because Play has no
 * record of that binary. The first real exercise of this file is a build
 * downloaded from a Play testing track by a licensed tester account.
 *
 * So every function here is written to fail into a known state rather than
 * to be correct by inspection, and the one rule that matters when it does
 * fail — *don't downgrade anybody* — lives in `nextEntitlement`, where it is
 * tested.
 *
 * ## The shape of a purchase
 *
 * `requestPurchase` does not return the purchase. The result arrives on
 * `purchaseUpdatedListener`, possibly much later, possibly on a launch days
 * after the one that asked (a pending cash payment settles whenever it
 * settles). That is why the listener is installed at startup by
 * `src/store/pro.ts` and not around the buy button.
 */

import {
  endConnection,
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  initConnection,
  isUserCancelledError,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
} from 'expo-iap';
import type { Purchase } from 'expo-iap';

import { PRO_PRODUCT_ID, ownsPro, toAcknowledge } from '@/lib/billing-rules';
import type { StoreAnswer } from '@/lib/pro';

/** Re-exported so callers need one import for the product, not two. */
export { PRO_PRODUCT_ID };

/**
 * Whether `initConnection` has succeeded in this process.
 *
 * Play's billing client is a connection to another app on the phone, which
 * means it can be dropped when that app updates. Rather than track its
 * health, every entry point calls `connect()` and this just keeps the common
 * case from re-initialising on every render.
 */
let connected = false;

/**
 * Opens the billing client, or reports why not.
 *
 * Idempotent. Returns false rather than throwing, because every caller's
 * response to a dead store is the same and it is never "show an error" —
 * see `nextEntitlement`.
 */
export async function connect(): Promise<boolean> {
  if (connected) return true;
  try {
    await initConnection();
    connected = true;
    return true;
  } catch (error) {
    connected = false;
    console.warn(`[billing] could not open the billing client: ${describe(error)}`);
    return false;
  }
}

/** Closes the client. Only for a deliberate teardown; normally never called. */
export async function disconnect(): Promise<void> {
  if (!connected) return;
  connected = false;
  try {
    await endConnection();
  } catch {
    // Nothing useful to do with a failure to hang up.
  }
}

/**
 * Play's localised price for Pro, or null if it cannot be had.
 *
 * Null is the normal answer on a sideloaded build and before the product is
 * active in Play Console, so the caller keeps its own fallback string rather
 * than showing a gap. Never guess at a currency: `displayPrice` is already
 * formatted for the account's country, and a hardcoded `$6.99` shown to
 * somebody paying in euros is a broken promise about the amount.
 */
export async function proPrice(): Promise<string | null> {
  if (!(await connect())) return null;
  try {
    const products = await fetchProducts({ skus: [PRO_PRODUCT_ID], type: 'in-app' });
    // Unknown ids are omitted rather than thrown, so an empty list is the
    // answer when the product is not live yet.
    const product = (products ?? []).find((p) => p.id === PRO_PRODUCT_ID);
    return product?.displayPrice ?? null;
  } catch (error) {
    console.warn(`[billing] could not read the price: ${describe(error)}`);
    return null;
  }
}

/**
 * Asks Play whether this account owns Pro.
 *
 * Returns one of the three answers rather than a boolean, which is the
 * point: a thrown query and a genuine "no" must not arrive at the caller
 * looking the same. See `StoreAnswer`.
 *
 * Acknowledges anything that needs it on the way past. A purchase made on
 * another device, or one whose acknowledgement failed at the time, is still
 * on its three-day clock, and this is the only code that runs often enough
 * to catch it.
 */
export async function askStore(): Promise<StoreAnswer> {
  if (!(await connect())) {
    return { kind: 'unreachable', why: 'the billing client would not open' };
  }
  try {
    const purchases = (await getAvailablePurchases()) ?? [];
    await acknowledgeAll(purchases);
    return ownsPro(purchases) ? { kind: 'owns' } : { kind: 'does-not-own' };
  } catch (error) {
    return { kind: 'unreachable', why: describe(error) };
  }
}

/**
 * Starts the purchase flow.
 *
 * Resolves when Play's sheet has been handed the request, **not** when
 * anything has been bought. The outcome arrives on the listeners below.
 * `true` means the sheet opened; `false` means it could not be asked for,
 * which is a different thing from being declined.
 */
export async function startPurchase(): Promise<boolean> {
  if (!(await connect())) return false;
  try {
    await requestPurchase({
      type: 'in-app',
      request: {
        google: { skus: [PRO_PRODUCT_ID] },
        apple: { sku: PRO_PRODUCT_ID },
      },
    });
    return true;
  } catch (error) {
    if (isUserCancelledError(error)) return true; // Asked and answered.
    console.warn(`[billing] could not open the purchase sheet: ${describe(error)}`);
    return false;
  }
}

/**
 * Tells Play a purchase has been honoured.
 *
 * Must happen within three days or Google refunds it and takes the
 * entitlement back, so this is called before the entitlement is written
 * rather than after — a write that fails can be retried next launch, and an
 * acknowledgement that never happens cannot.
 *
 * `isConsumable: false` is the whole character of this product: it is bought
 * once and owned forever, so the token is never consumed and Play keeps
 * reporting it to `getAvailablePurchases` on every device the account signs
 * into. That is what makes "restore" work without an account system.
 */
export async function acknowledge(purchase: Purchase): Promise<void> {
  await finishTransaction({ purchase, isConsumable: false });
}

/** Acknowledges every purchase of Pro that still needs it, quietly. */
async function acknowledgeAll(purchases: readonly Purchase[]): Promise<void> {
  for (const purchase of toAcknowledge(purchases)) {
    try {
      // `toAcknowledge` filtered from this same list, so the cast is a
      // narrowing the type system cannot see rather than an assumption.
      await acknowledge(purchase as unknown as Purchase);
    } catch (error) {
      console.warn(`[billing] could not acknowledge a purchase: ${describe(error)}`);
    }
  }
}

/**
 * Installs the purchase listeners for the life of the process.
 *
 * Both are needed. The success listener is the only path by which a purchase
 * becomes an entitlement — including a pending one that settles days later,
 * which arrives with no button having been pressed. The error listener
 * exists so that a declined card stops the spinner.
 *
 * Returns a teardown, which the app never calls: the listeners should
 * outlive every screen, because the event they are waiting for does.
 */
export function listen(handlers: {
  onPurchase: (purchase: Purchase) => void;
  onError: (message: string, cancelled: boolean) => void;
}): () => void {
  const updated = purchaseUpdatedListener((purchase) => {
    handlers.onPurchase(purchase);
  });
  const failed = purchaseErrorListener((error) => {
    handlers.onError(describe(error), isUserCancelledError(error));
  });
  return () => {
    updated.remove();
    failed.remove();
  };
}

/** A string for the log out of whatever the store threw. */
function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'an error that will not describe itself';
  }
}
