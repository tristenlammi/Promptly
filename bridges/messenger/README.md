# The Messenger bridge, with one fix

Rooms shows Messenger chats through [mautrix-meta](https://github.com/mautrix/meta), somebody else's program, licensed AGPL-3.0-or-later. This folder builds version v26.12 of it (commit `45192fc3`) with one change:

- `recent-encrypted-chats.patch`: when it reads the list of encrypted chats it started from an old date and skipped every newer one, so recent one-to-one chats stayed empty. Written by egorprnn, [pull request 825](https://github.com/mautrix/meta/pull/825) for [issue 824](https://github.com/mautrix/meta/issues/824), taken as it was on 30 December 2026 (`bc35312d`). Not yet approved by the bridge's makers.

The source of what runs is that commit plus the patches in this folder; the patches are also inside the image, in `/usr/share/mautrix-meta/patches`.

**Going back:** as soon as an official version has the fix, name that version in `docker-compose.yml` again (by digest) and delete this folder.

    docker build --target test bridges/messenger   # the bridge's own tests
    docker build -t promptly-bridge-messenger:v26.12-p1 bridges/messenger
