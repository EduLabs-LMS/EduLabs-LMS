# EduLabs' Jitsi web image: the pinned upstream web image (pin.env BASE_IMAGE, by digest) with EduLabs' release tarball (build.cjs)
# laid over /usr/share/jitsi-meet. Nothing else changes: upstream's user (s6), entrypoint (/init), nginx, config generation and
# volumes are inherited from the base unchanged. Built on the VPS from this folder only (README.md); it downloads nothing (the base
# image is already on the host) and runs no build.
#
#   docker build --build-arg RELEASE=edulabs-jitsi-web-<stamp12>.tar.gz --build-arg EDULABS_WEB_STAMP=<stamp> \
#     -t localhost/edulabs-jitsi-web:<stamp12> .
FROM ghcr.io/jitsi/web@sha256:f2b3f749deb9b9d6d5b96cba50dc67f9c23a218af4fa13c63a7f17812ce4e147

ARG RELEASE
ARG EDULABS_WEB_STAMP
# ADD unpacks a local tarball. The release is root:root with files 0644 and folders 0755 (build.cjs packs it that way): readable by
# s6, writable by nobody but root, like the package's own files. jitsi-meet/ goes over the app (libs/, plus css/all.css or other
# installed files only when a patch changes them); edulabs/ (STAMP, STAMP.sha256, MANIFEST) to /usr/share/edulabs.
ADD ${RELEASE} /usr/share/

LABEL org.edulabs.jitsi-web.stamp="${EDULABS_WEB_STAMP}" \
      org.edulabs.jitsi-web.release="${RELEASE}" \
      org.edulabs.jitsi-web.base="ghcr.io/jitsi/web@sha256:f2b3f749deb9b9d6d5b96cba50dc67f9c23a218af4fa13c63a7f17812ce4e147" \
      org.opencontainers.image.title="EduLabs Jitsi Meet web" \
      org.opencontainers.image.source="https://github.com/jitsi/jitsi-meet (pinned in pin.env) + EduLabs patches"
