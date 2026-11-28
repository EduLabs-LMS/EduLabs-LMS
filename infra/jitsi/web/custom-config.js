// EduLabs live classes: appended by the web container to the generated config.js.
// Install: cp to ${CONFIG}/web/custom-config.js (runbook step 5). EduLabs also passes per-person options when it opens a
// class (students muted, camera off, their language); those cannot grant anything the token does not.

// Phones stay in the browser.
config.disableDeepLinking = true;
config.deeplinking = { disabled: true };

// The name comes from the token; students cannot change it, invite others or see third-party content.
config.readOnlyName = true;
config.disableInviteFunctions = true;
config.disableThirdPartyRequests = true;
config.gravatar = { disabled: true };
config.giphy = { enabled: false };
config.analytics = { disabled: true };

// No lobby UI (the lobby is off on the server too), no moderator hand-over to students.
config.securityUi = { hideLobbyButton: true, disableLobbyPassword: true };
config.remoteVideoMenu = { disableGrantModerator: true };

// Cameras may be on (students too, owner 2026-11-28): each person receives at most four videos, so a phone never downloads thirty.
config.channelLastN = 4;

// No Jitsi whiteboard for anyone (owner, 2026-11-14): its backend checks no token. Teachers share the EduLabs Board tab instead.
config.whiteboard = { enabled: false };
// Classes: one large video (the speaker, normally the teacher), never tile view: with 3+ people its small tiles request 180p.
config.disableTileView = true;
// Classes, audio: send each voice packet twice (Opus RED, where the browser supports it), so a lossy connection does not sound robotic; clearer mono voice.
config.enableOpusRed = true;
config.audioQuality.opusMaxAverageBitrate = 48000;
// Classes, video: more bitrate for the 720p layer so a moving camera stays sharp (upstream defaults: VP8 1.5, VP9 1.2, AV1 1.0 Mbit/s). Lower layers unchanged, so weak connections still get a smaller picture.
config.videoQuality.vp8.maxBitratesVideo = { low: 200000, standard: 500000, high: 2500000, fullHd: 3000000, ultraHd: 6000000, ssHigh: 2500000, none: 0 };
config.videoQuality.vp9.maxBitratesVideo = { low: 100000, standard: 300000, high: 2000000, fullHd: 2500000, ultraHd: 5000000, ssHigh: 2500000, none: 0 };
config.videoQuality.av1.maxBitratesVideo = { low: 100000, standard: 300000, high: 1800000, fullHd: 2000000, ultraHd: 4000000, ssHigh: 2500000, none: 0 };
