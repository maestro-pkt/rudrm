"""The three songs, and the MusicXML writer. Run by build.mjs: python songs.py <output folder>.

A bar is: chord | who sings (or "") | notes | words.
A note is a pitch and its length in eighths: d1 = D4 eighth, D2 = D5 quarter, r = rest, x = spoken.
"""
import re
import sys
from pathlib import Path
from xml.sax.saxutils import escape

SONGS = {
"01-everybody-wants-to-be-a-unicorn": dict(title="Everybody Wants to Be a Unicorn", fifths=1, beats=4, tempo=116, feel="Bouncy, like a trot", bars="""
G|MABEL:|d1 d1 g1 g1 b1 b1 a2|I have wool from head to toe,
C||e1 e1 g1 g1 C1 C1 b2|Soft and white as fall- ing snow,
Am||a1 a1 C1 C1 b1 a1 g2|But there's some- thing I would like
D7||a2 a2 g1 f#1 d2|Right here, on my head!
G|PEABODY:|d1 d1 g1 g1 b1 b1 a2|I have ears as big as sails,
C||e1 e1 g1 g1 C1 C1 b2|And the ti- di- est of tails,
Am||a1 a1 C1 C1 b1 a1 g2|But when I lie down at night,
D7||f#2 g1 a2 b1 C2|Here's my dream in- stead:
G|ALL:|b1 b1 b1 b1 D2 b2|Ev- 'ry- bod- y wants to
Em||b1 a1 g2 g1 e3|be a U- ni- corn,
C||e1 e1 g1 g1 e1 e1 g2|With a horn and a great big
D||a2 f#2 d4|spark- ly mane!
G||b1 b1 b1 b1 D2 b2|Ev- 'ry- bod- y wants to
Em||b1 a1 g2 g1 e3|be a U- ni- corn,
C||C2 b1 a1 g2 a2|Gal- lop- ing through the
D7||b1 a1 g1 f#1 a4|cher- ry blos- som rain!
Em|VEGETABLES:|b1 b1 b1 a1 g1 a1 b2|We're a car- rot, on- ion, spud,
Bm||d1 d1 f#1 f#1 a1 a1 f#2|Grow- ing nice- ly in the mud,
C||e1 e1 g1 g1 C1 b1 a2|E- ven we would like to try
D||a1 a1 b1 C1 D4|Trot- ting through the sky!
G|REGINALD:|d1 d1 g1 g1 b1 b1 a2|I'm the king of all the beasts,
C||e1 e1 g1 g1 C1 C1 b2|Fa- mous for my roy- al feasts,
Am||a1 a1 C1 C1 b1 a1 g2|Crowns fall off, and manes go flat,
D7|(pointing at CLOVER's horn)|f#1 g1 a1 b1 D4|What I need is THAT!
G|ALL:|b1 b1 b1 b1 D2 b2|Ev- 'ry- bod- y wants to
Em||b1 a1 g2 g1 e3|be a U- ni- corn,
C||e1 e1 g1 g1 e1 e1 g2|With a stamp and a swish and
D||a2 f#2 d4|off we go!
G||b1 b1 b1 b1 D2 b2|Ev- 'ry- bod- y wants to
Em||b1 a1 g2 g1 e3|be a U- ni- corn,
C||C1 C1 b1 a1 g2 a2|That's the on- ly thing we
D7||b2 a2 f#4|need to know!
C||C2 C2 C4|U- ni- corn!
D7||D2 C2 a4|U- ni- corn!
G||b2 a2 g4|U- ni- corn!
"""),
"02-everyone-knows": dict(title="Everyone Knows", fifths=-1, beats=4, tempo=108, feel="Sternly, like a tango", bars="""
Dm|GRANDMA EDNA:|d1 d1 f1 f1 a1 a1 f2|I have seen a thing or two,
Gm||g1 g1 bb1 bb1 a1 g1 d2|I have baked a pie or ten,
A7||e1 e1 g1 g1 a1 g1 e2|I have chased a greed- y goat
Dm||d1 e1 f1 e1 d4|Round and round the pen!
Dm||d1 d1 f1 f1 a1 a1 f2|I know thun- der, I know frost,
Gm||g1 g1 bb1 bb1 a1 g1 d2|I know when the milk will turn,
A7||e1 e1 g1 g1 a1 g1 e2|So sit down, my wool- ly friend,
Dm||a1 g1 f1 e1 d4|You have lots to learn!
F||a1 a1 C2 a4|Ev- 'ry- one knows
C||g1 a1 g2 e2 c2|that the moon's not cheese,
Gm||g1 g1 bb2 g4|Ev- 'ry- one knows
Dm||f1 g1 a2 f2 d2|that you don't hug bees!
Bb||f1 f1 bb2 bb1 C1 D2|Dirt is brown and a wheel's
F||C2 a6|a wheel,
A7||a2 a2 g1 e3|And u- ni- corns
Dm||f2 e2 d4|are not real!
Bb|MABEL:|d1 d1 f1 f1 bb1 a1 f2|Have you checked be- hind the hill?
F|GRANDMA EDNA:|C1 C1 a1 a1 g1 g1 f2|Yes, I have, and al- ways will.
Gm|PEABODY:|d1 d1 g1 g1 bb1 a1 g2|Have you asked them not to hide?
A7|GRANDMA EDNA: (quietly)|a1 a1 g1 g1 f1 f1 e2|Child, there's no one there. I tried.
F|(briskly again)|a1 a1 C2 a4|Ev- 'ry- one knows
C||g1 a1 g2 e2 c2|that a sock's a sock,
Gm||g1 g1 bb2 g4|Ev- 'ry- one knows
Dm||f1 g1 a2 f2 d2|you can't milk a rock!
Bb||f1 f1 bb2 bb1 C1 D2|Rain is wet and a meal's
F||C2 a6|a meal,
A7||a2 a2 g1 e3|And u- ni- corns,
A7||a2 bb2 a1 g3|no, u- ni- corns
A7||g4 e4|are not
Dm||d8|real!
Dm|ANIMALS: (very softly)|a1 bb2 a1 C2 a2|But what if they are?
Dm|GRANDMA EDNA: (spoken)|x2 r6|Hmph!
"""),
"03-what-if": dict(title="What If", fifths=0, beats=3, tempo=92, feel="Gently, like a music box", bars="""
C|INDIGO:|e2 f2 g2|What if the
Am||C4 a2|wind is
F||a2 g2 f2|some- bod- y
C||g4 e2|sing- ing
Dm||d2 e2 f2|Soft- ly, so
G7||a2 g2 f2|on- ly the
C||g2 e2 c2|small ones can
G||d6|hear?
C||e2 f2 g2|What if the
Am||C2 C2 a2|stars are the
F||a2 g2 f2|lan- terns they're
C||g4 e2|bring- ing,
Dm||d2 e2 f2|Light- ing the
G7||a2 g2 f2|way till it's
G7||g2 f2 d2|morn- ing and
C||c6|clear?
F|GRANDMA EDNA:|a2 a2 a2|I was a
F||C2 C2 a2|girl with a
C||g2 a2 g2|blan- ket, a-
C||e4 c2|wait- ing,
Dm||f2 f2 f2|Watch- ing this
Dm||a2 g2 f2|tree till the
G||g2 a2 b2|sky turned to
G7||D6|blue.
Em||b2 b2 b2|No- bod- y
Am||C2 b2 a2|came, so I
F||a2 g2 f2|stopped e- ven
C||e4 g2|hop- ing.
Dm||f2 f2 f2|That is what
G7||a2 g2 f2|grow- ing up
G7||d2 e2 f2|tells you to
C||e6|do.
C|MABEL:|e2 f2 g2|What if she
Am||C2 C2 a2|came, but you
F||a2 g2 f2|hap- pened to
C||g4 e2|miss her?
Dm||d2 e2 f2|What if she's
G7||a2 g2 f2|shy, just like
C||g2 e2 c2|me and like
G||d6|you?
C|ALL:|e2 f2 g2|What if the
Am||C2 C2 a2|world is a
F||a2 g2 f2|lit- tle bit
C||g4 e2|big- ger,
F||a2 a2 a2|Big- ger than
C||g2 g2 e2|an- y- thing
G7|(slowing)|f2 e2 d2|an- y- one
C||c6|knew?
"""),
}

STEPS = {"c": 0, "d": 2, "e": 4, "f": 5, "g": 7, "a": 9, "b": 11}
ALTER = {"": 0, "#": 1, "b": -1}
TYPES = {1: ("eighth", 0), 2: ("quarter", 0), 3: ("quarter", 1), 4: ("half", 0), 6: ("half", 1), 8: ("whole", 0)}
KINDS = {"": ("major", [0, 4, 7]), "m": ("minor", [0, 3, 7]), "7": ("dominant", [0, 4, 10])}
KEY = {1: {"F": 1}, -1: {"B": -1}, 0: {}}


def pitch(name):
    m = re.fullmatch(r"([a-gA-G])([#b]?)", name)
    return m[1].upper(), ALTER[m[2]], 5 if m[1].isupper() else 4


def spell(semitone, root):
    """A chord tone's name: the third and seventh letter above the root, so A7 has C#, not Db."""
    letters = "CDEFGAB"
    step, alter = root
    base = STEPS[step.lower()] + alter
    up = {0: 0, 3: 2, 4: 2, 7: 4, 10: 6}[semitone]
    letter = letters[(letters.index(step) + up) % 7]
    diff = (base + semitone - STEPS[letter.lower()] + 6) % 12 - 6
    return letter, diff


def note_xml(p, dur, state, key, staff="", voice=1, chord=False, extra=""):
    kind, dots = TYPES[dur]
    out = "<note>" + ("<chord/>" if chord else "")
    if p is None:
        out += "<rest/>"
    else:
        step, alter, octave = p
        out += f"<pitch><step>{step}</step>" + (f"<alter>{alter}</alter>" if alter else "") + f"<octave>{octave}</octave></pitch>"
    out += f"<duration>{dur}</duration><voice>{voice}</voice><type>{kind}</type>" + "<dot/>" * dots
    if p and state.get((step, octave), key.get(step, 0)) != alter:
        state[(step, octave)] = alter
        out += f"<accidental>{ {0: 'natural', 1: 'sharp', -1: 'flat'}[alter] }</accidental>"
    return out + staff + extra + "</note>"


def write(song):
    key, length = KEY[song["fifths"]], song["beats"] * 2
    bars = [b.split("|") for b in song["bars"].strip().splitlines()]
    voice, piano = [], []
    open_word = False
    for i, (chord, who, notes, words) in enumerate(bars, 1):
        where = f'{song["title"]}, bar {i}'
        toks = [re.fullmatch(r"([a-gA-Grx][#b]?)(\d)", t).groups() for t in notes.split()]
        assert sum(int(d) for _, d in toks) == length, f"{where}: wrong length"
        syllables = words.split()
        assert sum(n != "r" for n, _ in toks) == len(syllables), f"{where}: notes and words differ"
        root = re.match(r"[A-G][#b]?", chord)[0]
        r = (root[0], ALTER[root[1:]])
        kind, tones = KINDS[chord[len(root):]]
        attrs = (f'<attributes><divisions>2</divisions><key><fifths>{song["fifths"]}</fifths></key>'
                 f'<time><beats>{song["beats"]}</beats><beat-type>4</beat-type></time>')
        m = f'<measure number="{i}">'
        if i == 1:
            m += attrs + "<clef><sign>G</sign><line>2</line></clef></attributes>"
            m += (f'<direction placement="above"><direction-type><words font-weight="bold">{song["feel"]}</words></direction-type>'
                  f'<sound tempo="{song["tempo"]}"/></direction>')
        if who:
            m += f'<direction placement="above"><direction-type><words font-weight="bold">{escape(who)}</words></direction-type></direction>'
        m += (f"<harmony><root><root-step>{r[0]}</root-step>" + (f"<root-alter>{r[1]}</root-alter>" if r[1] else "")
              + f'</root><kind text="{chord[len(root):]}">{kind}</kind></harmony>')
        # beams: eighths next to each other inside the same half bar
        at, starts = 0, []
        for n, d in toks:
            starts.append((at, n, int(d)))
            at += int(d)
        beamed = [d == 1 and n not in "rx" for _, n, d in starts]
        group = [s // 4 for s, _, _ in starts]
        state, k = {}, 0
        for j, (_, n, d) in enumerate(starts):
            before = j > 0 and beamed[j] and beamed[j - 1] and group[j] == group[j - 1]
            after = j + 1 < len(starts) and beamed[j] and beamed[j + 1] and group[j] == group[j + 1]
            extra = f'<beam number="1">{"continue" if before and after else "end" if before else "begin"}</beam>' if before or after else ""
            if n != "r":
                word = syllables[k]
                k += 1
                more = word.endswith("-")
                how = ("middle" if open_word else "begin") if more else ("end" if open_word else "single")
                open_word = more
                extra += f"<lyric><syllabic>{how}</syllabic><text>{escape(word.rstrip('-'))}</text></lyric>"
            head = "<notehead>x</notehead>" if n == "x" else ""
            m += note_xml(None if n == "r" else ("B", 0 if key.get("B") is None else -1, 4) if n == "x" else pitch(n), d, state, key, staff=head, extra=extra)
        voice.append(m + ('<barline location="right"><bar-style>light-heavy</bar-style></barline>' if i == len(bars) else "") + "</measure>")

        # the accompaniment: bass on the strong beats, chord on the others
        m = f'<measure number="{i}">'
        if i == 1:
            m += attrs + '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'
        state, last = {}, i == len(bars)
        names = [spell(t, r) for t in tones]
        right = [(s, a, 4 if STEPS[s.lower()] < 9 else 3) for s, a in names]
        right.sort(key=lambda p: p[2] * 12 + STEPS[p[0].lower()] + p[1])
        hit = lambda d: "".join(note_xml(p, d, state, key, "<staff>1</staff>", 1, c > 0) for c, p in enumerate(right))
        rest = lambda: note_xml(None, 2, state, key, "<staff>1</staff>", 1)
        m += hit(length) if last else rest() + hit(2) + (hit(2) if song["beats"] == 3 else rest() + hit(2))
        m += f"<backup><duration>{length}</duration></backup>"
        low = lambda p: (p[0], p[1], 2 if STEPS[p[0].lower()] >= 7 else 3)
        fifth = low(spell(7, r))
        bass = [(low(r), length)] if last or song["beats"] == 3 else [(low(r), 4), (fifth, 4)]
        m += "".join(note_xml(p, d, state, key, "<staff>2</staff>", 2) for p, d in bass)
        piano.append(m + ('<barline location="right"><bar-style>light-heavy</bar-style></barline>' if last else "") + "</measure>")
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n'
            f'<score-partwise version="4.0"><work><work-title>{song["title"]}</work-title></work><part-list>'
            '<score-part id="P1"><part-name>Voice</part-name></score-part><score-part id="P2"><part-name>Piano</part-name></score-part></part-list>\n'
            '<part id="P1">' + "\n".join(voice) + '</part>\n<part id="P2">' + "\n".join(piano) + "</part></score-partwise>\n")


out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
for name, song in SONGS.items():
    (out / f"{name}.musicxml").write_text(write(song), encoding="utf-8", newline="\n")
