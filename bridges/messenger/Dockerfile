# The Messenger bridge of Rooms: mautrix-meta v26.12 (AGPL-3.0), with one fix
# that isn't in an official version yet. See README.md beside this file.
#
# Everything is pinned: the source by commit, its modules by its own go.sum,
# the images by digest. The result is the official image with only the program
# in it replaced.
FROM golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS source
RUN apk add --no-cache git build-base
WORKDIR /src
RUN git init -q . \
 && git fetch -q --depth 1 https://github.com/mautrix/meta.git 45192fc35cf42cbd19fea608a60b6d189ede4394 \
 && git checkout -q FETCH_HEAD
# In order of name: the second changes what the first left.
COPY *.patch /patches/
RUN for p in /patches/*.patch; do echo "$p"; git apply --check "$p" && git apply "$p" || exit 1; done
ENV GOTOOLCHAIN=local GOFLAGS=-mod=readonly
RUN go mod download

# docker build --target test bridges/messenger
FROM source AS test
# Two packages fail in the untouched v26.12 just the same (30 December 2026:
# messagix/crypto, one test; messagix/types, refused by vet), so they are left out.
RUN go test $(go list ./pkg/... | grep -v -e /messagix/crypto -e /messagix/types) && go vet ./pkg/messagix/

FROM source AS build
RUN MAUTRIX=$(awk '$1 == "maunium.net/go/mautrix" { print $2 }' go.mod) \
 && go build -trimpath -ldflags "-s -w -linkmode external -extldflags -static -X main.Tag=v0.2612.0 -X main.Commit=45192fc35cf42cbd19fea608a60b6d189ede4394 -X 'main.BuildTime=2026-12-30T00:00:00Z' -X 'maunium.net/go/mautrix.GoModVersion=$MAUTRIX'" -o /mautrix-meta ./cmd/mautrix-meta

FROM dock.mau.dev/mautrix/meta:v26.12@sha256:5a996399df188c6e5cf3a1c9c9636e488d1191f13b5eb12ed443d217bb360432
COPY --from=build /mautrix-meta /usr/bin/mautrix-meta
COPY --from=source /patches /usr/share/mautrix-meta/patches
LABEL org.opencontainers.image.source="https://github.com/mautrix/meta" org.opencontainers.image.licenses="AGPL-3.0-or-later" promptly.patches="1-recent-encrypted-chats (mautrix/meta pull request 825), 2-empty-encrypted-chats (Promptly)"
