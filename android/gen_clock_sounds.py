"""The Clock's own alarm sounds: app/src/main/res/raw/clock_<name>.wav.

    python gen_clock_sounds.py [name ...]      (needs numpy)

Everything is worked out here, nothing is recorded or downloaded. Each is a loop: what rings
on past the end comes back in at the start, so there's no gap and no click. They're made
equally loud. The page gets the same files (frontend/public/sounds).

They are all something plucked or struck that fades by itself, playing a tune with room in it.
Chords that swell, bells, birds and water were tried first and are harsh to wake up to.
"""
import sys
import wave
from pathlib import Path

import numpy as np

RATE = 22050
OUT = Path(__file__).resolve().parent / "app" / "src" / "main" / "res" / "raw"
WEB = Path(__file__).resolve().parent.parent / "frontend" / "public" / "sounds"


def loop(seconds):
    return np.zeros(int(RATE * seconds))


def put(track, at, sound):
    """Mix [sound] in at [at] seconds, round the end to the start."""
    i = (np.arange(len(sound)) + int(at * RATE)) % len(track)
    np.add.at(track, i, sound)


def note(name):
    step = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}[name[0]] + name.count("#") - name.count("b")
    return 440 * 2 ** ((step + 12 * (int(name[-1]) + 1) - 69) / 12)


def ring(freq, seconds, partials, attack=0.004):
    """A struck thing: partials of (times the pitch, how loud, how long it takes to fade)."""
    t = np.arange(int(RATE * seconds)) / RATE
    s = sum(a * np.exp(-t / d) * np.sin(2 * np.pi * freq * k * t) for k, a, d in partials)
    s *= np.minimum(t / attack, 1)
    return s * np.minimum((seconds - t) / 0.05, 1)


def room(track, wet=0.25):
    """A small room: soft echoes, each duller than the last."""
    out = track.copy()
    for ms, a in ((31, 0.5), (47, 0.42), (73, 0.36), (109, 0.28), (163, 0.2), (241, 0.13)):
        e = np.roll(track, int(RATE * ms / 1000))
        e = (np.roll(e, 1) + 2 * e + np.roll(e, -1)) / 4
        out += wet * a * e
    return out


# What each is made of: (times the pitch, how loud, how long it takes to fade).
HARP = tuple((k, k ** -2.2, 0.62 / k ** 0.9) for k in range(1, 7))
PIANO = tuple((k, k ** -2.4, 0.7 / k ** 0.8) for k in range(1, 6))
KALIMBA = ((1, 1, 0.42), (2, 0.1, 0.2), (5.4, 0.04, 0.04))
PAN = ((1, 1, 0.6), (2, 0.3, 0.4), (3, 0.08, 0.2))
BAR = ((1, 1, 0.38), (3.93, 0.28, 0.1), (9.2, 0.07, 0.04))


def marimba():
    """Wooden bars, a tune that walks up and settles."""
    x = loop(8)
    tune = [(0, "G4"), (0.5, "B4"), (1, "D5"), (1.5, "G5"), (2.25, "E5"), (2.75, "D5"), (4, "A4"), (4.5, "C5"), (5, "E5"), (5.5, "A5"), (6.25, "F#5"), (6.75, "D5")]
    for at, n in tune:
        put(x, at, ring(note(n), 1.6, BAR))
    for at, n in ((0, "G3"), (2, "E3"), (4, "A3"), (6, "D3")):
        put(x, at, 0.8 * ring(note(n), 2, ((1, 1, 0.7), (3.93, 0.15, 0.12))))
    return room(x)


def kalimba():
    """A thumb piano, small and round, with a rest after every line."""
    x = loop(9.6)
    tune = [(0, "F4"), (0.6, "A4"), (1.2, "C5"), (1.8, "F5"), (3, "C5"), (4.8, "D5"), (5.4, "A4"), (6, "F4"), (6.6, "C5"), (7.8, "A4")]
    for at, n in tune:
        put(x, at, ring(note(n), 2, KALIMBA, 0.005))
    for at, n in ((0, "F3"), (3, "C4"), (4.8, "D4"), (7.8, "F3")):
        put(x, at, 0.5 * ring(note(n), 2.4, KALIMBA, 0.006))
    return room(x)


def harp():
    """Four chords, plucked from the bottom up."""
    x = loop(12)
    chords = (("C4", "G4", "C5", "E5", "G5"), ("A3", "E4", "A4", "C5", "E5"), ("F3", "C4", "A4", "C5", "F5"), ("G3", "D4", "B4", "D5", "G5"))
    for i, c in enumerate(chords):
        for j, n in enumerate(c):
            put(x, i * 3 + j * 0.32, 0.8 * ring(note(n), 2.6, HARP, 0.005))
    return room(x)


def piano():
    """An old piano with felt on its hammers, slowly."""
    x = loop(12)
    tune = [(0, "E4"), (0.75, "G4"), (1.5, "C5"), (3, "B4"), (3.75, "G4"), (6, "A4"), (6.75, "C5"), (7.5, "E5"), (9, "D5"), (9.75, "G4")]
    for at, n in tune:
        put(x, at, ring(note(n), 3, PIANO, 0.014))
    for at, low in ((0, ("C3", "G3")), (3, ("G2", "D3")), (6, ("F2", "C3")), (9, ("G2", "D3"))):
        for n in low:
            put(x, at, 0.5 * ring(note(n), 3.2, PIANO, 0.018))
    return room(x)


def handpan():
    """A steel pan played with the fingers: warm, unhurried."""
    x = loop(9.6)
    tune = [(0, "G3"), (0.6, "D4"), (1.2, "G4"), (1.8, "B4"), (3, "D4"), (4.8, "E4"), (5.4, "B4"), (6, "G4"), (6.6, "D5"), (7.8, "G4")]
    for at, n in tune:
        put(x, at, ring(note(n), 3, PAN, 0.007))
    return room(x)


def timer():
    """The marimba again, four notes and a rest: a timer that's done."""
    x = loop(3.2)
    for at, n in ((0, "G4"), (0.25, "B4"), (0.5, "D5"), (1, "G5")):
        put(x, at, ring(note(n), 1.6, BAR))
    for at, n in ((0, "G3"), (1, "D4")):
        put(x, at, 0.7 * ring(note(n), 2, ((1, 1, 0.6), (3.93, 0.12, 0.12))))
    return room(x)


def soft():
    """Two wooden notes, once: the rest between sets is over."""
    x = loop(1.8)
    for at, n in ((0, "D5"), (0.17, "G5")):
        put(x, at, ring(note(n), 1.4, BAR))
    put(x, 0, 0.5 * ring(note("G3"), 1.4, ((1, 1, 0.4), (3.93, 0.1, 0.1))))
    return room(x, 0.18)


LOUD = 0.211851338216218


def loud(x):
    """How loud it is to the ear: by its louder half-seconds."""
    w = RATE // 2
    power = np.array([np.mean(x[i:i + w] ** 2) for i in range(0, len(x) - w + 1, w // 2)])
    return float(np.sqrt(np.percentile(power, 85)))


def main():
    for name in sys.argv[1:] or ("marimba", "kalimba", "harp", "piano", "handpan", "timer", "soft"):
        x = globals()[name]()
        x -= x.mean()
        x *= LOUD / loud(x)
        # The tallest peaks bend instead of breaking.
        x = np.where(np.abs(x) > 0.6, np.sign(x) * (0.6 + 0.35 * np.tanh((np.abs(x) - 0.6) / 0.35)), x)
        for out in (OUT, WEB):
            with wave.open(str(out / f"clock_{name}.wav"), "wb") as f:
                f.setnchannels(1)
                f.setsampwidth(2)
                f.setframerate(RATE)
                f.writeframes((x * 32767).astype("<i2").tobytes())
        print(f"{name}: {len(x) / RATE:.1f} s, peak {np.abs(x).max():.2f}, seam {abs(x[0] - x[-1]):.3f}")


main()
