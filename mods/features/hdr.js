import { configRead, configChangeEmitter } from "../config.js";
import { debugLog } from "../shared/debugLog.js";
import { scheduleTimeout } from "../shared/scheduler.js";
// "Allow HDR" (enableHdr, on by default). On many Tizen TVs HDR videos play much
// too dark, and YouTube TV has no SDR choice. While the setting is off:
//  1. MediaSource.isTypeSupported answers false for HDR types.
//  2. adblock.js calls applyHdrFormatFilter, which removes the HDR video formats
//     from a player response as long as an SDR video format is left.
// While it is on, nothing is wrapped or filtered.
//
// Order matters twice:
//  - The wrapper goes on after experimentalResolution.js and codecPreference.js, so
//    it sees the full type. experimentalResolution.js drops eotf before it passes on.
//  - The format filter runs before the codec and quality filters. After them, an HDR
//    VP9 format could already have pushed out the only SDR format of its height.

// VP9 profile 2, PQ or HLG as a name (eotf=...) or as a codec string field
// (.09.16. / .09.18.: BT.2020 primaries, then the transfer).
var HDR_TYPE = /vp0?9\.0?2|smpte2084|arib-std-b67|bt2020|\.09\.1[68](?!\d)/i;
var HDR_COLOR = /BT2020|SMPTEST2084|ARIB_STD_B67/i;

// Installed once, by whichever bundle loads first (early.js or userScript.js).
var OWNER_KEY = "__axotubeHdrOwner";
var hdrConfigListener = null;

export function isHdrFormat(format) {
  if (!format || typeof format !== "object") return false;
  if (HDR_TYPE.test(format.mimeType || "") || /HDR/i.test(format.qualityLabel || "")) return true;
  var color = format.colorInfo;
  return !!color && HDR_COLOR.test((color.primaries || "") + " " + (color.transferCharacteristics || ""));
}

function isVideoFormat(format) {
  return !!format && typeof format.mimeType === "string" && format.mimeType.indexOf("video/") === 0;
}

function stripHdrFormats(streamingData) {
  var formats = streamingData && streamingData.adaptiveFormats;
  if (!Array.isArray(formats)) return;
  var hasSdrVideo = false;
  var kept = formats.filter(function (format) {
    if (!isVideoFormat(format)) return true;
    if (isHdrFormat(format)) return false;
    hasSdrVideo = true;
    return true;
  });
  var hdrCount = formats.length - kept.length;
  if (!hdrCount) return;
  if (hasSdrVideo) streamingData.adaptiveFormats = kept;
  debugLog("playback", hasSdrVideo ? "HDR formats removed:" : "HDR formats kept, no SDR format:", hdrCount);
}

export function applyHdrFormatFilter(response) {
  if (!response || typeof response !== "object") return;
  stripHdrFormats(response.streamingData);
  if (response.playerResponse) stripHdrFormats(response.playerResponse.streamingData);
}

function installHdrTypeCheck() {
  var MS = window.MediaSource;
  if (!MS || typeof MS.isTypeSupported !== "function") return;
  var nextIsTypeSupported = MS.isTypeSupported;
  MS.isTypeSupported = function (type) {
    if (HDR_TYPE.test(String(type))) return false;
    return nextIsTypeSupported.call(MS, type);
  };
}

export function initHdr() {
  if (typeof window === "undefined") return;
  if (!window[OWNER_KEY]) {
    window[OWNER_KEY] = true;
    if (configRead("enableHdr") === false) {
      try {
        installHdrTypeCheck();
      } catch (e) {
        console.warn("[AxoTube:hdr] Could not install the HDR check:", e);
      }
    }
  }

  // YouTube asks isTypeSupported at start and keeps the answers, so a change
  // reloads the app. Registered in both bundles, outside the owner check.
  if (!hdrConfigListener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    hdrConfigListener = function (event) {
      if (event && event.detail && event.detail.key === "enableHdr") {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      }
    };
    configChangeEmitter.addEventListener("configChange", hdrConfigListener);
  }
}

export function destroyHdr() {
  if (hdrConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", hdrConfigListener);
  }
  hdrConfigListener = null;
}
