"""A person's timers, alarms and cities on all of their devices.

A phone keeps its own and rings without this server (``clock/Clock.kt`` in Promptly
for Android). What is here is a copy, so that a timer shows on every device and can be
stopped from any of them. The parts:

* ``models.py``: three small tables;
* ``service.py``: how the devices' versions become one, and who sees what;
* ``live.py``: telling the other devices that something changed;
* ``routines.py``: the home routine an alarm may start, and why never a door;
* ``router.py``: ``/api/clock``.

Everything is the person's own. A timer they share with a group is shown to the people
in it, and nothing else ever is; an administrator is no exception and there is no
admin route.
"""
