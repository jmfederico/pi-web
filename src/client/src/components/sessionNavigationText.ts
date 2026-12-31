import { localization } from "../localization/browser";
import { renderActionActivityIndicator, type ActivityIndicatorKind } from "./activityBadge";
import definitions from "./sessionNavigation.messages";

export const sessionNavigationMessages = localization.registerMessages("core.sessionNavigation", definitions);

export function renderSessionActivity(kind: ActivityIndicatorKind | undefined, unread: boolean) {
  const label = kind === "sending" ? sessionNavigationMessages.t("sending") : sessionNavigationMessages.t("active");
  return renderActionActivityIndicator(kind, label, unread ? sessionNavigationMessages.t("unreadActivity") : undefined);
}
