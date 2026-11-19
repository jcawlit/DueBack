/**
 * What the store said, and what the app is allowed to conclude from it.
 *
 * None of the billing code can run on a laptop — Google refuses billing to
 * an app it did not install, so `src/lib/billing.ts` is first exercised by a
 * build downloaded from a Play testing track. That is exactly why the
 * decisions were pulled out of it: the three or four judgements that can
 * cost somebody money are pure functions, and they are tested here.
 *
 * Each describe block below is a way to lose a sale or take something away
 * from somebody who paid.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FREE,
  GRANTED,
  PRE_LAUNCH,
  PURCHASED,
  nextEntitlement,
  type Entitlement,
  type StoreAnswer,
} from '../src/lib/pro.ts';
import {
  PRO_PRODUCT_ID,
  needsAcknowledgement,
  ownsPro,
  toAcknowledge,
  type OwnedPurchase,
} from '../src/lib/billing-rules.ts';

const purchase = (over: Partial<OwnedPurchase> = {}): OwnedPurchase => ({
  productId: PRO_PRODUCT_ID,
  purchaseState: 'purchased',
  isAcknowledgedAndroid: true,
  ...over,
});

describe('reading what Play owns', () => {
  it('owns Pro when there is a finished purchase of it', () => {
    assert.equal(ownsPro([purchase()]), true);
  });

  it('owns nothing from an empty list', () => {
    // The ordinary free user, and also every user of a build Play has never
    // heard of. The caller is what distinguishes those - see the
    // unreachable tests below.
    assert.equal(ownsPro([]), false);
  });

  it('does not count a pending purchase', () => {
    /*
     * The one that pays for this file. Google Play takes payment methods
     * that settle later - cash at a convenience store, a bank transfer, a
     * card the bank wants to confirm - and reports the purchase as
     * `pending` for hours or days while that happens.
     *
     * Counting it would hand the app to anybody willing to start a cash
     * payment and never walk to the shop.
     */
    assert.equal(ownsPro([purchase({ purchaseState: 'pending' })]), false);
  });

  it('does not count a state Play would not name', () => {
    assert.equal(ownsPro([purchase({ purchaseState: 'unknown' })]), false);
  });

  it('ignores a purchase of something else', () => {
    assert.equal(ownsPro([purchase({ productId: 'some_other_thing' })]), false);
  });

  it('finds Pro among other purchases', () => {
    const purchases = [
      purchase({ productId: 'some_other_thing' }),
      purchase({ purchaseState: 'pending', productId: 'another' }),
      purchase(),
    ];
    assert.equal(ownsPro(purchases), true);
  });
});

describe('acknowledging, which has a three-day clock', () => {
  /*
   * Google refunds an unacknowledged purchase after three days and revokes
   * the entitlement with it. A missed acknowledgement is not untidy
   * bookkeeping: it takes the money back out of somebody's account and the
   * features off their phone, days later, for no reason they can see.
   */

  it('needs acknowledging when Play has not been told', () => {
    assert.equal(needsAcknowledgement(purchase({ isAcknowledgedAndroid: false })), true);
  });

  it('needs acknowledging when the field is absent', () => {
    // Android-only and optional. Acknowledging twice is harmless; not
    // acknowledging once costs the sale, so absent reads as not done.
    assert.equal(needsAcknowledgement(purchase({ isAcknowledgedAndroid: undefined })), true);
  });

  it('needs acknowledging when the field is null', () => {
    assert.equal(needsAcknowledgement(purchase({ isAcknowledgedAndroid: null })), true);
  });

  it('does not need acknowledging twice', () => {
    assert.equal(needsAcknowledgement(purchase({ isAcknowledgedAndroid: true })), false);
  });

  it('never acknowledges a pending purchase', () => {
    // There is nothing to confirm yet and Play rejects the attempt.
    assert.equal(
      needsAcknowledgement(purchase({ purchaseState: 'pending', isAcknowledgedAndroid: false })),
      false,
    );
  });

  it('collects every unacknowledged purchase of Pro, and nothing else', () => {
    const mine = purchase({ isAcknowledgedAndroid: false });
    const theirs = purchase({ productId: 'other', isAcknowledgedAndroid: false });
    const done = purchase({ isAcknowledgedAndroid: true });

    assert.deepEqual(toAcknowledge([mine, theirs, done]), [mine]);
  });

  it('walks more than one, because each has its own clock', () => {
    // Possible after a refund and a re-purchase. Reducing to the first
    // would leave the second to be refunded silently.
    const a = purchase({ isAcknowledgedAndroid: false });
    const b = purchase({ isAcknowledgedAndroid: null });
    assert.equal(toAcknowledge([a, b]).length, 2);
  });
});

describe('offline must never downgrade you', () => {
  /*
   * The rule the whole store is built around, and the one that was prose
   * until this file existed.
   *
   * An audiobook is listened to on a plane, on the underground, in a
   * basement, and in a country where somebody turned data off to avoid
   * roaming. A phone that cannot reach Play does not know that a purchase is
   * absent - it knows nothing at all, and those are different.
   */

  const unreachable: StoreAnswer = { kind: 'unreachable', why: 'on a plane' };

  it('leaves a purchase alone when Play cannot be reached', () => {
    assert.deepEqual(nextEntitlement(PURCHASED, unreachable), PURCHASED);
  });

  it('leaves a grant alone when Play cannot be reached', () => {
    assert.deepEqual(nextEntitlement(GRANTED, unreachable), GRANTED);
  });

  it('leaves the free app alone when Play cannot be reached', () => {
    // Silence is not a gift either. Nothing is learned, so nothing changes.
    assert.deepEqual(nextEntitlement(FREE, unreachable), FREE);
  });

  it('is the same answer however many times it is asked', () => {
    let e: Entitlement = PURCHASED;
    for (let i = 0; i < 50; i += 1) e = nextEntitlement(e, unreachable);
    assert.deepEqual(e, PURCHASED, 'a fortnight offline is still a fortnight paid for');
  });
});

describe('what an answer from Play changes', () => {
  it('grants Pro when Play says the account owns it', () => {
    assert.deepEqual(nextEntitlement(FREE, { kind: 'owns' }), PURCHASED);
  });

  it('records it as purchased, not granted', () => {
    // The distinction is what a support question turns on: one of these was
    // paid for and one was given away.
    assert.equal(nextEntitlement(FREE, { kind: 'owns' }).source, 'purchased');
  });

  it('takes a purchase back when Play says the account does not own it', () => {
    // A refund, or a different Google account signed in. Play answered, so
    // the answer is acted on.
    assert.deepEqual(nextEntitlement(PURCHASED, { kind: 'does-not-own' }), FREE);
  });

  it('leaves the free app free', () => {
    assert.deepEqual(nextEntitlement(FREE, { kind: 'does-not-own' }), FREE);
  });

  it('does not let a denial clear a grant', () => {
    /*
     * Play will always say `does-not-own` to somebody who was given Pro
     * rather than charged for it: the reviewer Google sends, a tester,
     * anybody holding the unlock code. If a denial cleared grants, every
     * one of them would lose Pro on the first launch that reached the
     * network - including, on review day, the reviewer.
     */
    assert.deepEqual(nextEntitlement(GRANTED, { kind: 'does-not-own' }), GRANTED);
  });

  it('does not let a denial clear the pre-launch grant either', () => {
    // Same state by another name, and the same reasoning.
    assert.deepEqual(nextEntitlement(PRE_LAUNCH, { kind: 'does-not-own' }), PRE_LAUNCH);
  });

  it('upgrades a grant to a purchase if the holder buys it anyway', () => {
    assert.deepEqual(nextEntitlement(GRANTED, { kind: 'owns' }), PURCHASED);
  });
});
