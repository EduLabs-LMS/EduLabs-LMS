// The class audio/video quality settings of infra/jitsi/web/custom-config.js (owner, 2026-11-28; DECISIONS.md "Jitsi web build and
// class quality"), shared by the fast test (scripts/live-class.test.cjs) and the slow browser test (scripts/jitsi-web-build-browser.cjs).
'use strict';
// lib-jitsi-meet's codec defaults in the pinned build (read from the served libs/*.js, 2026-11-28).
const UPSTREAM = {
  vp8: { low: 200000, standard: 500000, high: 1500000, fullHd: 3000000, ultraHd: 6000000, ssHigh: 2500000, none: 0 },
  vp9: { low: 100000, standard: 300000, high: 1200000, fullHd: 2500000, ultraHd: 5000000, ssHigh: 2500000, none: 0 },
  av1: { low: 100000, standard: 300000, high: 1000000, fullHd: 2000000, ultraHd: 4000000, ssHigh: 2500000, none: 0 },
};
// Only the 720p ("high") layer is raised; every other tier stays the upstream default.
const HIGH = { vp8: 2500000, vp9: 2000000, av1: 1800000 };
const EXPECTED = Object.fromEntries(Object.entries(UPSTREAM).map(([c, t]) => [c, { ...t, high: HIGH[c] }]));
const OPUS_MAX_AVERAGE_BITRATE = 48000;

/** Problems with a config object's class quality settings ([] = as decided). */
function qualityProblems(config) {
  const out = [];
  if (config.disableSimulcast === true) out.push('disableSimulcast is true (single stream is not used: weak links would get no video)');
  if (config.enableOpusRed !== true) out.push(`enableOpusRed is ${config.enableOpusRed}, not true`);
  if (config.audioQuality?.opusMaxAverageBitrate !== OPUS_MAX_AVERAGE_BITRATE) out.push(`audioQuality.opusMaxAverageBitrate is ${config.audioQuality?.opusMaxAverageBitrate}`);
  for (const [codec, tiers] of Object.entries(EXPECTED)) {
    const got = config.videoQuality?.[codec]?.maxBitratesVideo || {};
    if (JSON.stringify(Object.keys(got).sort()) !== JSON.stringify(Object.keys(tiers).sort())) out.push(`${codec} tiers are ${Object.keys(got)}`);
    for (const [tier, v] of Object.entries(tiers)) if (got[tier] !== v) out.push(`${codec}.${tier} is ${got[tier]}, not ${v}`);
  }
  return out;
}
module.exports = { UPSTREAM, HIGH, EXPECTED, OPUS_MAX_AVERAGE_BITRATE, qualityProblems };
