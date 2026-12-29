# Trying Promptly Home on a real house (developers)

A test copy of Promptly can be connected to somebody's real Home Assistant
without being able to switch anything in it, except the devices you name.

`HOME_ONLY_ENTITIES` is read by the backend from its environment only; nothing
in the app shows or changes it.

| Value | What this server may operate |
| :-- | :-- |
| not set | everything (a normal install) |
| `none`, empty, or anything that isn't an entity id | nothing |
| `light.floor_lamp` (or several, with commas) | those, one at a time |

With it set, every scene, script, group action and room switch that isn't
entirely those devices is refused before it leaves Promptly, with a sentence
that says why. Looking is never limited.

A stack made with `scripts/stack.sh` always has it, and it starts as `none`.
(`HOME_ONLY_ENTITIES=all` in front of the script takes it off. That is for the
browser tests, whose Home Assistant is a pretend one. Never use it with a real
house.)

1. Start the test copy. Nothing in the house can be switched:

   ```bash
   bash scripts/stack.sh up home
   ```

2. Open its address (`bash scripts/stack.sh ls`), make an admin account, turn
   Home on in Settings, This Promptly, Home, and connect: the Home Assistant's address, and a
   token made for this test. A separate Home Assistant user that isn't an
   administrator is best. The address must be one a container can reach: the
   machine's address on the network, or `http://host.docker.internal:8123` when
   Home Assistant runs on the same computer. `localhost` doesn't work.
3. Check that the rooms, names and states are right, and that tapping a lamp is
   refused.
4. Find the lamp's id: in Home Assistant, open the lamp, then its settings; the
   entity id is there (`light.something`).
5. Start the stack again with that one lamp. The connection stays, and comes
   back by itself:

   ```bash
   HOME_ONLY_ENTITIES=light.something bash scripts/stack.sh up home --no-build
   ```

6. Try the lamp: from its tile, from its panel, from the other side (switch it
   in Home Assistant and watch the page), through the assistant, and from an
   automation. Anything else stays refused.
7. Afterwards: Home settings → Disconnect, delete the token in Home Assistant,
   and take the stack down with its data:

   ```bash
   bash scripts/stack.sh down home
   ```
