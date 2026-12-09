/**
 * What this phone is entitled to, and how that survives being offline.
 *
 * The rules about *which* features an entitlement unlocks are in
 * `src/lib/pro.ts` and are pure. This holds the entitlement itself: where it
 * is read from, where it is written, and the one rule that matters more than
 * any of them.
 *
 * ## Offline must never downgrade you
 *
 * An audiobook is listened to on a plane, on the underground, in a basement,
 * in a country where somebody turned data off to avoid roaming. If the app
 * cannot reach Google Play it does **not** know that a purchase is absent —
 * it knows nothing at all, and those are different. Treating silence as "not
 * paid" would take the app away from somebody who bought it, at the exact
 * moment they cannot do anything about it.
 *
 * So the last answer is cached on the device and kept. Only Play saying
 * *"this account does not own it"* revokes anything; an error, a timeout or
 * no network at all leaves the cache exactly where it was.
 *
 * ## Why it is read synchronously
 *
 * Every gate is asked during render, by a screen deciding what to draw. An
 * entitlement that arrives a frame later means a Pro user watching their own
 * features flicker on at launch. So the cached value is loaded once at
 * startup alongside the other preferences and read straight out of state
 * from then on.
 */

import { create } from 'zustand';
import { SETTING_KEYS, getSetting, setSetting } from '@/db/schema';
import {
  FREE,
  GRANTED,
  PRE_LAUNCH,
  nextEntitlement,
  type Entitlement,
} from '@/lib/pro';
import { PRO_PRODUCT_ID, ownsPro } from '@/lib/billing-rules';
import { acknowledge, askStore, listen, proPrice, startPurchase } from '@/lib/billing';

type ProState = {
  entitlement: Entitlement;
  /**
   * False until the cache has been read. Screens do not generally wait for
   * it — the starting value is the honest "unknown", and unknown is treated
   * as free so nothing paid-for is shown to somebody who has not got it.
   */
  loaded: boolean;

  /** Reads the cached entitlement. Called once, at startup. */
  load: () => Promise<void>;
  /**
   * Records what the store has told us, and caches it.
   *
   * Only ever called with an answer. Not being able to ask is not an answer
   * and must not reach this — see `couldNotAsk`.
   */
  set: (next: Entitlement) => Promise<void>;
  /**
   * Called when Play could not be reached at all.
   *
   * Does nothing on purpose, and exists so that the doing-nothing is written
   * down and can be tested. A caller that swallowed the error silently would
   * look identical right up until somebody changed it.
   */
  couldNotAsk: (why: string) => void;

  /*
   * The upgrade sheet, opened from wherever somebody met a locked control.
   *
   * Mounted once at the root like the confirmation dialog, for the same
   * reason: a navigation stack keeps the screens below the current one
   * mounted, so a copy on each screen would put several identical sheets up
   * at once.
   */
  sheetOpen: boolean;
  /** What the listener was reaching for. For the log, and for deciding later
   * which locked control actually sells the upgrade. */
  sheetFrom: string | null;
  openSheet: (from: string) => void;
  closeSheet: () => void;

  /** True while a purchase is in flight. */
  buying: boolean;
  /** True while "Already bought it" is checking Google Play. */
  restoring: boolean;
  /**
   * Why Pro cannot be bought right now, or null when it can.
   *
   * Starts non-null until Play quotes a price, so a button that looks ready
   * and then fails is avoided.
   */
  unavailableReason: string | null;
  /** Result of the last "Already bought it" check, when nothing was restored. */
  restoreNotice: string | null;
  /**
   * What Pro costs, as Play says it.
   *
   * Starts as the fallback and is replaced the moment the store answers,
   * because Play's string is localised and currency-correct and this one is
   * neither. Never parsed — it is only ever shown.
   */
  price: string;
  buy: () => Promise<void>;
  restore: () => Promise<void>;
  /**
   * Opens the billing client, installs the purchase listeners and asks Play
   * what this account owns. Called once at startup, after `load`.
   */
  openStore: () => Promise<void>;
  /**
   * Grants Pro from an unlock code, and answers whether the code was right.
   *
   * This is how Google's reviewer sees the paid features — they will not buy
   * the app, and a review that cannot reach the Pro screens is a rejection.
   * It is also how this phone keeps Pro without paying for it, now that the
   * entitlement switch is gone.
   */
  redeem: (code: string) => Promise<boolean>;
  /** Drops a grant, to see the free app. Only ever removes access. */
  relock: () => Promise<void>;
};

/**
 * Shown on the button. A string rather than a number because Google Play
 * hands back a localised, currency-correct one, and this is what it replaces.
 */
export const PRO_PRICE_FALLBACK = '$6.99';

const STORE_UNAVAILABLE =
  'Google Play is not available right now. Check your connection and try again.';

const RESTORE_NOT_FOUND =
  'No previous purchase of Due Back Pro was found on this Google account.';

const RESTORE_UNREACHABLE =
  'Could not reach Google Play right now. Check your connection and try again.';

/**
 * Whether there is a store to buy from.
 *
 * Now true, and three things followed from flipping it: the buy button stops
 * explaining itself, the pre-launch grant in `load()` became `FREE`, and the
 * entitlement switch left Settings in every build including release ones.
 *
 * That last part is why this is a constant and not `__DEV__`. The switch had
 * to be visible in the release APKs this app is actually tested with — a
 * `__DEV__` gate would have hidden it from exactly the builds that go on the
 * phone — and it had to become unreachable the moment it could matter. One
 * flag did both, and it is greppable.
 *
 * It stays rather than being deleted because it is still the answer to "why
 * is there no way to give myself Pro", and because the unlock below is what
 * replaced it.
 */
export const BILLING_WIRED = true;

/**
 * The code that grants Pro without paying, or undefined if this build has
 * none.
 *
 * Read from the environment rather than written here, because this
 * repository is public: a constant in the source is a constant anybody can
 * read on GitHub without even downloading the app. It lives in `.env.local`,
 * which `.gitignore` already excludes — see `.env.example`.
 *
 * This is not security and does not pretend to be. Any client-side unlock
 * can be pulled out of an APK by somebody determined, and an MIT-licensed
 * app can simply be rebuilt without the check. What it buys is that the code
 * is not sitting in a file the curious will read, which is the actual threat
 * to a one-time purchase at this price.
 *
 * Unset is handled properly: the field never appears and `redeem` always
 * says no, so a build made without the variable has no unlock at all rather
 * than one with an empty password.
 */
const UNLOCK_CODE = process.env.EXPO_PUBLIC_PRO_UNLOCK_CODE?.trim() || undefined;

/** Whether this build can be unlocked by code at all. */
export const UNLOCK_AVAILABLE = UNLOCK_CODE !== undefined;

/**
 * Shown when Play has taken a payment that has not settled.
 *
 * A real and common state, not an error: Play supports cash at a
 * convenience store, bank transfer, and cards that need the bank's
 * confirmation, and a purchase sits pending for hours or days while one of
 * those completes. Pro unlocks itself when it clears — the listener is
 * installed for the life of the process precisely so that it can land on a
 * launch nobody pressed a button on.
 */
const PAYMENT_PENDING =
  'Google is still processing your payment. Pro unlocks itself as soon as it clears.';

export const usePro = create<ProState>((set) => ({
  /*
   * Free until proven otherwise. Not `PRE_LAUNCH`: a first frame that shows
   * Pro features and then takes them away is worse than one that shows the
   * free app and then adds them.
   */
  entitlement: FREE,
  loaded: false,

  load: async () => {
    try {
      const cached = await getSetting(SETTING_KEYS.entitlement);
      if (cached === 'pro') {
        set({ entitlement: { pro: true, source: 'purchased' }, loaded: true });
        return;
      }
      if (cached === 'granted') {
        set({ entitlement: { pro: true, source: 'granted' }, loaded: true });
        return;
      }
      if (cached === 'free') {
        set({ entitlement: FREE, loaded: true });
        return;
      }
      /*
       * Nothing cached. Before billing was wired this was the pre-launch
       * grant and everybody got everything; now it is the free app, and the
       * only things that write anything else are a purchase, a restore and
       * the unlock code.
       *
       * Deliberately not persisted. An absent row means "Play has never been
       * asked", which is worth keeping distinct from a stored `free` meaning
       * "Play said no" — and `openStore` is about to ask.
       */
      set({ entitlement: BILLING_WIRED ? FREE : PRE_LAUNCH, loaded: true });
    } catch {
      // A database that will not answer is not evidence of anything. Leave
      // the entitlement alone and let the next launch try again.
      set({ loaded: true });
    }
  },

  set: async (next) => {
    set({ entitlement: next });
    const stored = !next.pro ? 'free' : next.source === 'granted' ? 'granted' : 'pro';
    try {
      await setSetting(SETTING_KEYS.entitlement, stored);
    } catch {
      // It is in memory for this run, and the next launch will ask again.
      // Failing the purchase over a failed write would be the wrong trade.
    }
  },

  couldNotAsk: (why) => {
    console.warn(`[pro] could not reach the store, keeping the cached entitlement: ${why}`);
  },

  sheetOpen: false,
  sheetFrom: null,
  openSheet: (from) => {
    set({ sheetOpen: true, sheetFrom: from, restoreNotice: null });
    /*
     * If Play could not be reached at launch (for instance in aeroplane mode)
     * or had not quoted a price yet, ask again when the listener opens the
     * sheet so they do not have to force-stop once back online.
     */
    const { unavailableReason } = usePro.getState();
    if (unavailableReason && unavailableReason !== PAYMENT_PENDING) {
      void proPrice().then((nextPrice) => {
        if (!nextPrice) return;
        usePro.setState((s) =>
          s.unavailableReason === PAYMENT_PENDING
            ? { price: nextPrice }
            : { price: nextPrice, unavailableReason: null },
        );
      });
    }
  },
  closeSheet: () => set({ sheetOpen: false, restoreNotice: null }),

  buying: false,
  restoring: false,
  /*
   * Starts non-null and becomes null once Play has quoted a price. Until
   * then there is nothing to buy as far as this phone knows, and a button
   * that looks ready and then fails is worse than one that says so.
   */
  unavailableReason: STORE_UNAVAILABLE,
  restoreNotice: null,
  price: PRO_PRICE_FALLBACK,

  openStore: async () => {
    /*
     * Listeners before anything else, and before the price. A purchase can
     * arrive without this launch having asked for one — a payment that
     * settled overnight, or a purchase made on another device — and the
     * window for catching it starts now.
     */
    installListeners();

    const price = await proPrice();
    set({
      price: price ?? PRO_PRICE_FALLBACK,
      unavailableReason: price ? null : STORE_UNAVAILABLE,
    });

    const answer = await askStore();
    if (answer.kind === 'unreachable') {
      usePro.getState().couldNotAsk(answer.why);
      return;
    }
    await usePro.getState().set(nextEntitlement(usePro.getState().entitlement, answer));
  },

  /*
   * Asks Play to open its sheet, and then stops.
   *
   * The outcome does not come back here. `requestPurchase` resolves once
   * Play has the request, and the purchase — or the declined card, or the
   * dismissed sheet — arrives on a listener, possibly days later. So this
   * sets `buying` and the listener is what clears it.
   */
  buy: async () => {
    const state = usePro.getState();
    if (state.buying || state.restoring) return;
    set({ buying: true, restoreNotice: null });

    const asked = await startPurchase();
    if (!asked) {
      set({ buying: false, unavailableReason: STORE_UNAVAILABLE });
      return;
    }

    /*
     * A dismissed sheet normally reaches the error listener, which clears
     * this. The timer is for when it does not: a stuck "One moment..." with
     * no way out is the worst of the available failures, and clearing the
     * flag early costs nothing because the listener still works afterwards.
     */
    setTimeout(() => {
      if (usePro.getState().buying) usePro.setState({ buying: false });
    }, PURCHASE_SHEET_TIMEOUT_MS);
  },

  restore: async () => {
    const state = usePro.getState();
    if (state.buying || state.restoring) return;
    set({ restoring: true, restoreNotice: null });

    const answer = await askStore();
    set({ restoring: false });

    if (answer.kind === 'unreachable') {
      usePro.getState().couldNotAsk(answer.why);
      set({ restoreNotice: RESTORE_UNREACHABLE });
      return;
    }
    if (usePro.getState().unavailableReason === STORE_UNAVAILABLE) {
      void proPrice().then((nextPrice) => {
        if (!nextPrice) return;
        usePro.setState((s) =>
          s.unavailableReason === PAYMENT_PENDING
            ? { price: nextPrice }
            : { price: nextPrice, unavailableReason: null },
        );
      });
    }
    /*
     * Unlike the startup sync, a `does-not-own` here is acted on: somebody
     * asked the question out loud and Play answered it. `nextEntitlement`
     * still keeps that answer from clearing a grant.
     */
    const next = nextEntitlement(usePro.getState().entitlement, answer);
    await usePro.getState().set(next);
    if (next.pro) {
      set({ sheetOpen: false, unavailableReason: null, restoreNotice: null });
      return;
    }
    set({ restoreNotice: RESTORE_NOT_FOUND });
  },

  redeem: async (code) => {
    if (UNLOCK_CODE === undefined) return false;
    // Case- and space-insensitive: this gets typed by somebody reading it
    // off a form on another screen.
    if (code.trim().toLowerCase() !== UNLOCK_CODE.toLowerCase()) return false;
    await usePro.getState().set(GRANTED);
    return true;
  },

  relock: async () => {
    await usePro.getState().set(FREE);
  },
}));

/** How long a purchase sheet may hold the button before it gives up. */
const PURCHASE_SHEET_TIMEOUT_MS = 90_000;

/**
 * Whether the purchase listeners are installed in this process.
 *
 * Installed once and never removed. The event they wait for outlives every
 * screen — a pending payment can settle on a launch days after the one
 * that started it — so there is nothing to tear down and no component
 * that should own them.
 */
let listening = false;

function installListeners(): void {
  if (listening) return;
  listening = true;

  listen({
    onPurchase: (purchase) => {
      void recordPurchase(purchase);
    },
    onError: (message, cancelled) => {
      usePro.setState({ buying: false });
      if (!cancelled) console.warn(`[pro] the purchase did not complete: ${message}`);
    },
  });
}

/**
 * Turns a purchase from Play into an entitlement.
 *
 * Acknowledging comes first, deliberately. Google refunds an unacknowledged
 * purchase after three days and revokes the entitlement with it, so the
 * order is: tell Play it landed, then write it down. A write that fails is
 * retried on the next launch by `openStore`; an acknowledgement that never
 * happens takes the money back out of somebody's account days later for no
 * visible reason.
 */
async function recordPurchase(purchase: Parameters<typeof acknowledge>[0]): Promise<void> {
  if (purchase.productId !== PRO_PRODUCT_ID) return;

  if (!ownsPro([purchase])) {
    // Pending, or a state Play would not name. Not Pro yet, and not a
    // failure either — say so, and leave the listener to catch the rest.
    usePro.setState({ buying: false, unavailableReason: PAYMENT_PENDING });
    return;
  }

  try {
    await acknowledge(purchase);
  } catch (error) {
    console.warn(`[pro] could not acknowledge the purchase: ${String(error)}`);
  }

  await usePro.getState().set(nextEntitlement(usePro.getState().entitlement, { kind: 'owns' }));
  usePro.setState({ buying: false, sheetOpen: false, unavailableReason: null, restoreNotice: null });
}

/**
 * A gate, as a hook.
 *
 *     const canTag = useGate(canUseCharacters);
 *
 * Reads the rule against the current entitlement and re-renders when it
 * changes, which is what makes a purchase take effect without a restart.
 */
export function useGate<T>(gate: (entitlement: Entitlement) => T): T {
  return usePro((s) => gate(s.entitlement));
}

/**
 * The same, outside React — for the stores, which are not components and
 * cannot use a hook.
 */
export function gate<T>(rule: (entitlement: Entitlement) => T): T {
  return rule(usePro.getState().entitlement);
}
