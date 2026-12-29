"""The Clock's own alarm sounds: app/src/main/res/raw/clock_<name>.wav.

    python gen_clock_sounds.py [name ...]      (needs numpy)

Everything is worked out here, nothing is recorded or downloaded. Each is a loop: what rings
on past the end comes back in at the start, so there's no gap and no click. They're made
equally loud, as loud as clock_alarm.wav ("Chimes"), which was here first and stays as it is.
"""
import sys
import wave
from pathlib import Path

import numpy as np

RATE = 22050
OUT = Path(__file__).resolve().parent / "app" / "src" / "main" / "res" / "raw"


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


def dawn():
    """Slow chords that swell and give way to each other, with one high note over them."""
    x = loop(12)
    chords = [("D3", "A3", "D4", "F#4", "A4"), ("B2", "F#3", "D4", "E4", "A4"), ("G2", "D3", "B3", "D4", "G4"), ("A2", "E3", "A3", "C#4", "E4")]
    t = np.arange(int(RATE * 5.4)) / RATE
    swell = np.sin(np.pi * np.clip(t / 5.4, 0, 1)) ** 1.6
    for i, c in enumerate(chords):
        for n in c:
            f = note(n)
            s = sum(a * np.sin(2 * np.pi * f * k * (1 + d) * t) for k, a in ((1, 1), (2, 0.35), (3, 0.12)) for d in (-0.0012, 0.0012))
            put(x, i * 3, s * swell * 0.2)
    for at, n in ((1.2, "A5"), (4.4, "F#5"), (7.2, "D5"), (10.3, "E5")):
        put(x, at, 0.5 * ring(note(n), 3, ((1, 1, 0.9), (2, 0.25, 0.5)), 0.03))
    return room(x, 0.4)


def marimba():
    """Wooden bars, a tune that walks up and settles."""
    x = loop(8)
    bar = ((1, 1, 0.38), (3.93, 0.28, 0.1), (9.2, 0.07, 0.04))
    tune = [(0, "G4"), (0.5, "B4"), (1, "D5"), (1.5, "G5"), (2.25, "E5"), (2.75, "D5"), (4, "A4"), (4.5, "C5"), (5, "E5"), (5.5, "A5"), (6.25, "F#5"), (6.75, "D5")]
    for at, n in tune:
        put(x, at, ring(note(n), 1.6, bar))
    for at, n in ((0, "G3"), (2, "E3"), (4, "A3"), (6, "D3")):
        put(x, at, 0.8 * ring(note(n), 2, ((1, 1, 0.7), (3.93, 0.15, 0.12))))
    return room(x)


def drops():
    """Water into a bowl: each drop's note slides up as it lands."""
    x = loop(8)
    rng = np.random.default_rng(7)
    scale = [note(n) for n in ("E5", "G5", "A5", "B5", "D6", "E6")]
    at = 0.0
    while at < 7.7:
        f = scale[rng.integers(len(scale))]
        t = np.arange(int(RATE * 0.9)) / RATE
        phase = 2 * np.pi * np.cumsum(f * (1 + 0.16 * np.exp(-t / 0.02) * -1 + 0.03 * (1 - np.exp(-t / 0.05)))) / RATE
        put(x, at, rng.uniform(0.5, 1) * np.sin(phase) * np.exp(-t / 0.14) * np.minimum(t / 0.003, 1))
        at += float(rng.choice([0.25, 0.375, 0.5, 0.75]))
    for a, n in ((0, "E3"), (4, "A3")):
        put(x, a, 0.45 * ring(note(n), 4, ((1, 1, 1.4), (2, 0.3, 0.8)), 0.25))
    return room(x, 0.5)


def bells():
    """Low bells a long way off, slowly."""
    x = loop(10)
    bell = ((0.5, 0.35, 2.4), (1, 1, 1.7), (1.19, 0.3, 1.1), (1.5, 0.22, 0.9), (2, 0.4, 0.8), (2.52, 0.16, 0.45), (3, 0.1, 0.3))
    for at, n in ((0, "F4"), (1.25, "C5"), (2.5, "A4"), (5, "Bb4"), (6.25, "F4"), (7.5, "G4")):
        put(x, at, ring(note(n), 5, bell, 0.008))
    return room(x, 0.3)


def birds():
    """A few birds, answering each other, over almost nothing."""
    x = loop(9)
    rng = np.random.default_rng(21)

    def chirp(f0, f1, dur, wobble=0.0):
        t = np.arange(int(RATE * dur)) / RATE
        f = f0 + (f1 - f0) * (t / dur) ** 0.7 + wobble * np.sin(2 * np.pi * 28 * t)
        s = np.sin(2 * np.pi * np.cumsum(f) / RATE)
        return s * np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 0.8

    for start, base, n in ((0.2, 2500, 4), (2.1, 3300, 6), (3.9, 2100, 3), (5.3, 2700, 5), (7.2, 3500, 4)):
        at = start
        for i in range(n):
            up = rng.uniform(-0.18, 0.22)
            d = rng.uniform(0.07, 0.17)
            put(x, at, rng.uniform(0.5, 1) * chirp(base * (1 - up / 2), base * (1 + up), d, base * 0.03 * (i % 2)))
            at += d + rng.uniform(0.05, 0.12)
    for a, c in ((0, ("C4", "G4")), (4.5, ("A3", "E4"))):
        for n in c:
            t = np.arange(int(RATE * 5.6)) / RATE
            put(x, a, 0.16 * np.sin(2 * np.pi * note(n) * t) * np.sin(np.pi * t / 5.6) ** 1.5)
    return room(x, 0.6)


def loud(x):
    """As loud to the ear as the first one: by its louder half-seconds, and never clipping."""
    w = RATE // 2
    power = np.array([np.mean(x[i:i + w] ** 2) for i in range(0, len(x) - w + 1, w // 2)])
    return float(np.sqrt(np.percentile(power, 85)))


def main():
    with wave.open(str(OUT / "clock_alarm.wav")) as f:
        target = loud(np.frombuffer(f.readframes(f.getnframes()), "<i2") / 32768)
    for name in sys.argv[1:] or ("dawn", "marimba", "drops", "bells", "birds"):
        x = globals()[name]()
        x -= x.mean()
        x *= target / loud(x)
        # The tallest peaks bend instead of breaking.
        x = np.where(np.abs(x) > 0.6, np.sign(x) * (0.6 + 0.35 * np.tanh((np.abs(x) - 0.6) / 0.35)), x)
        with wave.open(str(OUT / f"clock_{name}.wav"), "wb") as f:
            f.setnchannels(1)
            f.setsampwidth(2)
            f.setframerate(RATE)
            f.writeframes((x * 32767).astype("<i2").tobytes())
        print(f"{name}: {len(x) / RATE:.1f} s, peak {np.abs(x).max():.2f}, seam {abs(x[0] - x[-1]):.3f}")


main()
