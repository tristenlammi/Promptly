"""Other chat apps inside Rooms (docs/rooms-bridges.md).

A bridge is somebody else's program, run unchanged in a container of its own,
that keeps one chat app's sign-in and speaks the Matrix protocol towards us.
This package is the little Matrix server it talks to, and what turns what it
says into chats in Rooms:

* ``kinds``       the apps Promptly knows, one description each
* ``messenger``   what is particular to Messenger, and nothing else may be
* ``setup``       the bridge's settings and shared tokens, made on first start
* ``homeserver``  the calls the bridge makes to us
* ``inbound``     what arrived, written down as a message in Rooms
* ``outbound``    what a person did in Rooms, handed to the bridge
* ``provision``   signing in and out, by the bridge's own steps
* ``people``      one person, one chat; and saving somebody as a contact
* ``router``      what the screens ask for

Every connected account, and every chat that comes with it, is one person's.
"""
