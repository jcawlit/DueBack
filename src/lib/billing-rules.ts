/**
 * Reading what Google Play hands back about a purchase.
 *
 * Two questions, both of which look obvious and are not:
 *
 * 1. Does this account own Pro?
 * 2. Does this purchase still need acknowledging?
 *
 * ## Why it imports nothing
 *
 * Same reason as `src/lib/pro.ts`: `node --test` can load this file
 * directly, so both rules below are tested without a device, an emulator or
 * a Play account. The purchase shape is declared here structurally rather
 * than imported from `expo-iap` — the fields used are a subset of its
 * `Purchase` type and the real objects satisfy it, while a runtime import
 * would make every rule here device-only.
 *
 * `tests/billing-rules.test.ts` pins the agreement with the real type.
 */

/**
 * The managed product in Play Console. One product, bought once, never
 * expires, never consumed.
 *
 * It is a bare id rather than a reverse-DNS one because Play scopes product
 * ids to the app; `com.dueback.audiobooks.due_back_pro` would only repeat the
 * package name back at itself.
 */
export const PRO_PRODUCT_ID = 'due_back_pro';

/**
 * The part of Play's `Purchase` these rules read.
 *
 * `purchaseState` is the whole reason this type is not just `{ productId }`.
 */
export type OwnedPurchase = {
  productId: string;
  /** `'pending'` is a real, common state — see `ownsPro`. */
  purchaseState: 'pending' | 'purchased' | 'unknown';
  /** Android only, and absent until Play has been told the purchase landed. */
  isAcknowledgedAndroid?: boolean | null;
};

/**
 * Whether these purchases entitle the account to Pro.
 *
 * **A pending purchase does not count**, and that is the rule worth having
 * a test for. Google Play has payment methods that settle later — cash at a
 * convenience store, bank transfer, a card that needs the bank's
 * confirmation — and a purchase sits in `pending` for hours or days while
 * one of those completes. Play reports it the whole time.
 *
 * Granting Pro on `pending` would hand the app to anybody willing to start a
 * cash payment and never finish it, and `unknown` is no better founded. Only
 * `purchased` is money that exists.
 *
 * Returning false here is not a denial on its own: a caller that cannot
 * reach Play must report `unreachable` rather than asking this. See
 * `nextEntitlement` in `src/lib/pro.ts`.
 */
export function ownsPro(
  purchases: readonly OwnedPurchase[],
  productId: string = PRO_PRODUCT_ID,
): boolean {
  return purchases.some((p) => p.productId === productId && p.purchaseState === 'purchased');
}

/**
 * Whether Play is still waiting to be told this purchase arrived.
 *
 * **Google refunds an unacknowledged purchase after three days** and revokes
 * the entitlement with it. So this is not bookkeeping: a missed
 * acknowledgement takes the money back out of the account and the Pro
 * features off the phone, several days later, for no visible reason.
 *
 * Only a `purchased` purchase can be acknowledged — a pending one has
 * nothing to confirm yet, and Play rejects the attempt.
 *
 * Absent and `null` both read as unacknowledged. The field is Android-only
 * and optional, and the safe direction is obvious: acknowledging twice is
 * harmless, and not acknowledging once costs the sale.
 */
export function needsAcknowledgement(purchase: OwnedPurchase): boolean {
  return purchase.purchaseState === 'purchased' && purchase.isAcknowledgedAndroid !== true;
}

/**
 * The purchases of this product that must be acknowledged, in the order
 * given.
 *
 * Usually none or one. More than one is possible after a refund and a
 * re-purchase, and each still has its own three-day clock, so the list is
 * walked rather than reduced to the first.
 */
export function toAcknowledge(
  purchases: readonly OwnedPurchase[],
  productId: string = PRO_PRODUCT_ID,
): OwnedPurchase[] {
  return purchases.filter((p) => p.productId === productId && needsAcknowledgement(p));
}
