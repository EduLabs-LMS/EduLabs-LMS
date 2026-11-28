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
// Classes: send ONE video stream (one resolution, frame-rate layers only) from every browser, so a teacher's whole upload goes into the picture students see; Firefox otherwise splits it into 180p/360p/720p copies.
config.disableSimulcast = true;
