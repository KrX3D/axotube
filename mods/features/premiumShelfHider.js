/**
 * premiumShelfHider.js - recognises the YouTube Premium rows on Home, such as
 * "Even more content with YouTube Premium" (setting `hidePremiumShelves`).
 *
 * The row is an ordinary shelfRenderer with normal video tiles; only its header
 * sets it apart. The title sits in an avatarLockupRenderer and the badge there
 * has a YPC (YouTube paid content) style, e.g. BADGE_STYLE_TYPE_YPC_TRANSPARENT.
 *
 * "YouTube Premium" is a brand name and the same in every language, so it is
 * matched on its own. A YPC badge only counts together with "premium" in the
 * title, because paid films may carry YPC badges as well.
 *
 * Pure and ES5. processShelves (ads/shelves.js) calls it only while the setting
 * is on. The ad blocker's own rule (tvhtml5Metadata.hideLogo) is separate.
 */
import { shelfTitle } from "./ads/rules.js";

var RE_PREMIUM = /premium/i;
var RE_YOUTUBE_PREMIUM = /youtube\s+premium/i;

function joinedTitle(title) {
  if (!title) return "";
  if (typeof title === "string") return title;
  if (typeof title.simpleText === "string") return title.simpleText;
  if (!Array.isArray(title.runs)) return "";
  return title.runs
    .map(function (run) {
      return (run && run.text) || "";
    })
    .join("");
}

function hasPaidContentBadge(lockup) {
  if (!lockup || !Array.isArray(lockup.badges)) return false;
  return lockup.badges.some(function (badge) {
    var renderer = badge && badge.metadataBadgeRenderer;
    return !!renderer && String(renderer.style || "").indexOf("YPC") !== -1;
  });
}

export function isPremiumShelf(shelve) {
  var sr =
    shelve && (shelve.shelfRenderer || shelve.clusterShelfRenderer || shelve.clusterShelfViewModel);
  if (!sr) return false;
  var header = sr.headerRenderer && sr.headerRenderer.shelfHeaderRenderer;
  var lockup = header && header.avatarLockup && header.avatarLockup.avatarLockupRenderer;
  var title =
    joinedTitle(lockup && lockup.title) ||
    joinedTitle(header && header.title) ||
    joinedTitle(sr.title) ||
    shelfTitle(sr);
  if (!RE_PREMIUM.test(title)) return false;
  return RE_YOUTUBE_PREMIUM.test(title) || hasPaidContentBadge(lockup);
}
