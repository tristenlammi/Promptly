# Linux build/test image for the app. Official Rust image plus git and the packages the
# desktop shell needs (see app/shell/README.md). Runs as a non-root user, because several
# tests depend on file permissions.
FROM rust:1-bookworm
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      git build-essential curl wget file pkg-config libssl-dev \
      libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev \
      procps psmisc python3 \
    && rm -rf /var/lib/apt/lists/*
RUN rustup component add clippy
RUN useradd -m -u 1000 dev && mkdir -p /cache /work && chown dev:dev /cache /work
USER dev
ENV CARGO_HOME=/cache/cargo CARGO_TARGET_DIR=/cache/target RUSTUP_HOME=/usr/local/rustup
WORKDIR /work/app
