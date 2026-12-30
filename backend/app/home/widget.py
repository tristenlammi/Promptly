"""One card of a home: on the Home page (``layout.py``), or on Today (the
person's ``today_home`` setting, ``auth/schemas.py``). Ids, the person's own
title and where it sits; nothing a device reported. Imports nothing of Home,
so the settings can use it."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_ITEMS = 40
Screen = Literal["wide", "narrow", "phone"]
Cell = tuple[
    Annotated[int, Field(ge=0, lt=60)], Annotated[int, Field(ge=0, lt=1000)],
    Annotated[int, Field(ge=1, le=60)], Annotated[int, Field(ge=1, le=40)],
]


class Widget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=24, pattern=r"^[A-Za-z0-9_-]+$")
    type: Literal["device", "room", "scenes", "group", "music", "rest", "lights", "automations", "doors", "batteries"]
    size: Literal["s", "m", "l"]
    # The person's own words for it ("Favourites"), or the device's name when it was added.
    title: str | None = Field(default=None, max_length=60)
    # "box/entity" for a device or the speaker music starts on.
    key: str | None = Field(default=None, max_length=200)
    # A room's id ("" is "not in a room yet").
    area: str | None = Field(default=None, max_length=120)
    items: list[str] | None = Field(default=None, max_length=MAX_ITEMS)
    # Where it was put, per kind of screen: column, row, width and height in
    # cells. A screen that isn't here arranges itself.
    at: dict[Screen, Cell] | None = None

    @field_validator("items")
    @classmethod
    def _not_too_long(cls, v: list[str] | None) -> list[str] | None:
        if any(len(i) > 200 for i in v or []):
            raise ValueError("That's too long.")
        return v
