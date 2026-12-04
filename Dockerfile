# syntax=docker/dockerfile:1
# Mixer Maestro — self-contained Bun binary image.

FROM docker.io/oven/bun:1.4.5 AS build
ARG VERSION=0.7.10
WORKDIR /src
ENV VERSION=${VERSION}

# package-lock.json is still the source of truth while the repository finishes
# its Bun migration; Bun reads and migrates it during install.
COPY package.json package-lock.json ./
RUN bun install

COPY . .
RUN bun run build:all

FROM docker.io/library/debian:bookworm-slim AS runtime
ARG VERSION=0.7.10
ENV DEBIAN_FRONTEND=noninteractive
LABEL org.opencontainers.image.title="Mixer Maestro" \
      org.opencontainers.image.description="One binary for X32, WING and SQ control, signal flow and surfaces" \
      org.opencontainers.image.source="https://github.com/phedders/MixerMaestro" \
      org.opencontainers.image.version="${VERSION}"

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    libasound2 \
    passwd \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --home /var/lib/mixer-maestro \
       --shell /usr/sbin/nologin mixer-maestro \
  && mkdir -p /var/lib/mixer-maestro /etc/mixer-maestro \
  && chown -R mixer-maestro:mixer-maestro /var/lib/mixer-maestro

COPY --from=build /src/dist-bin/mixer-maestro /usr/local/bin/mixer-maestro
COPY mixer-maestro.example.json /etc/mixer-maestro/config.example.json
COPY README.md /usr/share/doc/mixer-maestro/README.md
COPY docs/proxy.md /usr/share/doc/mixer-maestro/proxy.md
COPY docs/surfaces.md /usr/share/doc/mixer-maestro/surfaces.md
COPY docs/packaging.md /usr/share/doc/mixer-maestro/packaging.md
COPY docs/mixers.md /usr/share/doc/mixer-maestro/mixers.md

USER mixer-maestro
WORKDIR /var/lib/mixer-maestro

# One public port for the main menu, Flows, Mixer, Proxy and Surfaces.
EXPOSE 8091/tcp
EXPOSE 10023/udp
EXPOSE 5004-5100/udp

# A missing MIXER_MAESTRO_CONFIG starts in demo mode; mount a config to go live.
VOLUME ["/etc/mixer-maestro", "/var/lib/mixer-maestro"]

HEALTHCHECK --interval=30s --timeout=4s --start-period=12s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8091/proxy/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/mixer-maestro"]
