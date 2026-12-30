# The Messenger bridge, with two fixes

Rooms shows Messenger chats through [mautrix-meta](https://github.com/mautrix/meta), somebody else's program, licensed AGPL-3.0-or-later. This folder builds version v26.12 of it (commit `45192fc3`) with two changes, applied in order of name:

- `1-recent-encrypted-chats.patch`: when it reads the list of encrypted chats it started from an old date and skipped every newer one, so recent one-to-one chats stayed empty. Written by egorprnn, [pull request 825](https://github.com/mautrix/meta/pull/825) for [issue 824](https://github.com/mautrix/meta/issues/824), taken as it was on 30 December 2026 (`bc35312d`). Not yet approved by the bridge's makers.
- `2-empty-encrypted-chats.patch`: ours. The first one mends the reading of the list, but a chat that is here already and stayed empty got nothing from it: the bridge fetches history only when it makes a chat. Now an empty encrypted chat gets its last messages when the bridge hears of it again, and older messages can be asked for in it. It is not known whether that works at Messenger's end until a real account has done it.

The source of what runs is that commit plus the patches in this folder; the patches are also inside the image, in `/usr/share/mautrix-meta/patches`.

**Going back:** as soon as an official version has the first fix, and no encrypted chat is empty any more (the second matters only to chats made before it), name that version in `docker-compose.yml` again (by digest) and delete this folder.

    docker build --target test bridges/messenger   # the bridge's own tests
    docker build -t promptly-bridge-messenger:v26.12-p2 bridges/messenger
