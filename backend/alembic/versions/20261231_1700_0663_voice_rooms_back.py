"""Voice rooms are back beside a group's chats.

0640 put away every voice room nobody had written in, because a group could
call from then on. Those rooms are easy to tell: a voice room, put away, and
not one somebody removed (that sets ``removed_at`` too). They come back as
they were, with their settings. The ones that were written in became topics
and stay topics; their words are there.

Names were for computers ("movie-night"); they're tidied as 0640 tidied the
topics' names.

Revision ID: 0663_voice_rooms_back
"""
from __future__ import annotations

from alembic import op

revision = "0663_voice_rooms_back"
down_revision = "0662_only_chats"
branch_labels = None
depends_on = None

BACK = """
    UPDATE rooms SET
        archived_at = NULL,
        name = CASE WHEN btrim(replace(name, '-', ' ')) = '' THEN name
                    ELSE upper(left(btrim(replace(name, '-', ' ')), 1)) || substr(btrim(replace(name, '-', ' ')), 2) END
    WHERE kind = 'voice' AND space_id IS NOT NULL AND archived_at IS NOT NULL AND removed_at IS NULL
"""


def upgrade() -> None:
    op.execute(BACK)


def downgrade() -> None:
    op.execute("UPDATE rooms SET archived_at = now() WHERE kind = 'voice' AND archived_at IS NULL")
