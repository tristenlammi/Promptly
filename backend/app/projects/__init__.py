"""Promptly Projects (``/api/projects``): a model works in one folder on the
owner's own computer, through a small program there (the "runner") that dials
out to this server.

What is here so far is the foundation, with no AI in it yet: the tables
(``models.py``), who may use it (``access.py``), pairing a computer and the
line to it (``runner_router.py``, ``relay.py``), and projects and their
threads (``router.py``). The plan is ``docs/projects-plan.md``.

Admin accounts only for now, and off for the whole server until an admin
turns it on. A project is its owner's alone: another admin gets a 404.
"""
