/**
 * The upgrade sheet, mounted once at the root.
 *
 * Same reasoning as `GlobalConfirm`: a navigation stack keeps the screens
 * beneath the current one mounted, so a copy on the Book screen and another
 * on the Library would put two identical sheets on screen together. Every
 * locked control in the app opens this one.
 */

import { ProSheet } from './ProSheet';
import { usePro } from '@/store/pro';
import { useTheme } from '@/store/theme';

export function GlobalProSheet() {
  useTheme((s) => s.version);
  const open = usePro((s) => s.sheetOpen);
  const price = usePro((s) => s.price);
  const buying = usePro((s) => s.buying);
  const restoring = usePro((s) => s.restoring);
  const unavailableReason = usePro((s) => s.unavailableReason);
  const restoreNotice = usePro((s) => s.restoreNotice);
  const closeSheet = usePro((s) => s.closeSheet);
  const buy = usePro((s) => s.buy);
  const restore = usePro((s) => s.restore);

  return (
    <ProSheet
      visible={open}
      /*
       * Play's own string where Play has been reachable, and the fallback
       * until then. Never assembled from a number here: `displayPrice`
       * arrives already formatted for the account's country, and a
       * hardcoded dollar amount shown to somebody paying in euros is a
       * broken promise about how much they are about to be charged.
       */
      price={price}
      unavailableReason={unavailableReason}
      restoreNotice={restoreNotice}
      busy={buying}
      restoring={restoring}
      onBuy={() => void buy()}
      onRestore={() => void restore()}
      onClose={closeSheet}
    />
  );
}
