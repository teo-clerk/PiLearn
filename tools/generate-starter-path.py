#!/usr/bin/env python3
"""Generate PiLearn's built-in zero-to-songs starter path assets.

Produces valid MusicXML and canonical ScoreDocument JSON (via the real
`pilearn_worker` parser and `ScoreDocumentBuilder`) under
`frontend/src/assets/demo/`, fixes missing titles on the existing graduation
pieces, and writes an ordered `catalog.json` with pedagogy metadata.

All musical pieces are original exercises or public-domain traditional /
classical works.
"""

from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from xml.sax.saxutils import escape

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKER_DIR = REPO_ROOT / "worker"
DEMO_DIR = REPO_ROOT / "frontend" / "src" / "assets" / "demo"

if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from pilearn_worker.models.score_document import OmrEngine, SourceKind
from pilearn_worker.parser.document_builder import BuildOptions, ScoreDocumentBuilder
from pilearn_worker.parser.musicxml_parser import parse_musicxml

NoteSpec = tuple[str | None, float]  # (pitch like "C4" or None for rest, quarterLength)


@dataclass(frozen=True)
class StarterPieceSpec:
    slug: str
    order: int
    title: str
    composer: str
    kind: str  # "exercise" | "public-domain"
    section: str  # "starter" | "graduation"
    level: int  # 0..5
    level_label: str
    hands: str  # "RH" | "BOTH"
    hands_path: str
    tempo_bpm: float
    key_signature: str
    teaches: str
    next_slug: str | None
    rh_measures: tuple[tuple[NoteSpec, ...], ...]
    lh_measures: tuple[tuple[NoteSpec, ...], ...] | None = None


STARTER_PIECES: tuple[StarterPieceSpec, ...] = (
    StarterPieceSpec(
        slug="find-middle-c",
        order=1,
        title="Find Middle C & Five-Finger Walk",
        composer="PiLearn Exercise",
        kind="exercise",
        section="starter",
        level=0,
        level_label="Step 1 · Absolute zero",
        hands="RH",
        hands_path="Right hand only",
        tempo_bpm=60.0,
        key_signature="C major",
        teaches="Locate Middle C (C4), rest fingers 1–5 on C–G, and play steady quarter and half notes.",
        next_slug="hot-cross-buns",
        rh_measures=(
            (("C4", 2.0), ("C4", 2.0)),
            (("C4", 1.0), ("D4", 1.0), ("E4", 1.0), ("F4", 1.0)),
            (("G4", 2.0), ("F4", 1.0), ("E4", 1.0)),
            (("D4", 1.0), ("D4", 1.0), ("C4", 2.0)),
        ),
    ),
    StarterPieceSpec(
        slug="hot-cross-buns",
        order=2,
        title="Hot Cross Buns",
        composer="Traditional (Public Domain)",
        kind="public-domain",
        section="starter",
        level=1,
        level_label="Step 2 · Three-note melody",
        hands="RH",
        hands_path="Right hand only",
        tempo_bpm=72.0,
        key_signature="C major",
        teaches="Play your first recognizable melody on three keys (E–D–C) with whole, half, and quarter notes.",
        next_slug="mary-had-a-little-lamb",
        rh_measures=(
            (("E4", 2.0), ("D4", 2.0)),
            (("C4", 4.0),),
            (("E4", 2.0), ("D4", 2.0)),
            (("C4", 4.0),),
            (("C4", 1.0), ("C4", 1.0), ("C4", 1.0), ("C4", 1.0)),
            (("D4", 1.0), ("D4", 1.0), ("D4", 1.0), ("D4", 1.0)),
            (("E4", 2.0), ("D4", 2.0)),
            (("C4", 4.0),),
        ),
    ),
    StarterPieceSpec(
        slug="mary-had-a-little-lamb",
        order=3,
        title="Mary Had a Little Lamb",
        composer="Traditional (Public Domain)",
        kind="public-domain",
        section="starter",
        level=1,
        level_label="Step 3 · Melodic skips",
        hands="RH",
        hands_path="Right hand only",
        tempo_bpm=80.0,
        key_signature="C major",
        teaches="Control repeated notes and skip cleanly from E4 up to G4 across two balanced 4-bar phrases.",
        next_slug="au-clair-de-la-lune",
        rh_measures=(
            (("E4", 1.0), ("D4", 1.0), ("C4", 1.0), ("D4", 1.0)),
            (("E4", 1.0), ("E4", 1.0), ("E4", 2.0)),
            (("D4", 1.0), ("D4", 1.0), ("D4", 2.0)),
            (("E4", 1.0), ("G4", 1.0), ("G4", 2.0)),
            (("E4", 1.0), ("D4", 1.0), ("C4", 1.0), ("D4", 1.0)),
            (("E4", 1.0), ("E4", 1.0), ("E4", 1.0), ("E4", 1.0)),
            (("D4", 1.0), ("D4", 1.0), ("E4", 1.0), ("D4", 1.0)),
            (("C4", 4.0),),
        ),
    ),
    StarterPieceSpec(
        slug="au-clair-de-la-lune",
        order=4,
        title="Au Clair de la Lune",
        composer="Traditional French (Public Domain)",
        kind="public-domain",
        section="starter",
        level=2,
        level_label="Step 4 · First left hand",
        hands="BOTH",
        hands_path="RH → LH → Both",
        tempo_bpm=76.0,
        key_signature="C major",
        teaches="Bring in the left hand on long root notes (C3, G2) under a gentle 3-note right-hand tune.",
        next_slug="lightly-row",
        rh_measures=(
            (("C4", 1.0), ("C4", 1.0), ("C4", 1.0), ("D4", 1.0)),
            (("E4", 2.0), ("D4", 2.0)),
            (("C4", 1.0), ("E4", 1.0), ("D4", 1.0), ("D4", 1.0)),
            (("C4", 4.0),),
            (("C4", 1.0), ("C4", 1.0), ("C4", 1.0), ("D4", 1.0)),
            (("E4", 2.0), ("D4", 2.0)),
            (("C4", 1.0), ("E4", 1.0), ("D4", 1.0), ("D4", 1.0)),
            (("C4", 4.0),),
        ),
        lh_measures=(
            (("C3", 4.0),),
            (("C3", 2.0), ("G2", 2.0)),
            (("C3", 2.0), ("G2", 2.0)),
            (("C3", 4.0),),
            (("C3", 4.0),),
            (("C3", 2.0), ("G2", 2.0)),
            (("C3", 2.0), ("G2", 2.0)),
            (("C3", 4.0),),
        ),
    ),
    StarterPieceSpec(
        slug="lightly-row",
        order=5,
        title="Lightly Row",
        composer="Traditional German (Public Domain)",
        kind="public-domain",
        section="starter",
        level=2,
        level_label="Step 5 · Hands together",
        hands="BOTH",
        hands_path="RH → LH → Both",
        tempo_bpm=84.0,
        key_signature="C major",
        teaches="Use all five right-hand fingers with steps and thirds over a steady two-beat left-hand accompaniment.",
        next_slug="ode-to-joy",
        rh_measures=(
            (("G4", 1.0), ("E4", 1.0), ("E4", 2.0)),
            (("F4", 1.0), ("D4", 1.0), ("D4", 2.0)),
            (("C4", 1.0), ("D4", 1.0), ("E4", 1.0), ("F4", 1.0)),
            (("G4", 1.0), ("G4", 1.0), ("G4", 2.0)),
            (("G4", 1.0), ("E4", 1.0), ("E4", 2.0)),
            (("F4", 1.0), ("D4", 1.0), ("D4", 2.0)),
            (("C4", 1.0), ("E4", 1.0), ("G4", 1.0), ("G4", 1.0)),
            (("C4", 4.0),),
        ),
        lh_measures=(
            (("C3", 2.0), ("G3", 2.0)),
            (("G2", 2.0), ("G3", 2.0)),
            (("C3", 2.0), ("G3", 2.0)),
            (("C3", 4.0),),
            (("C3", 2.0), ("G3", 2.0)),
            (("G2", 2.0), ("G3", 2.0)),
            (("C3", 2.0), ("G2", 2.0)),
            (("C3", 4.0),),
        ),
    ),
    StarterPieceSpec(
        slug="ode-to-joy",
        order=6,
        title="Ode to Joy (Theme)",
        composer="L. van Beethoven (Public Domain)",
        kind="public-domain",
        section="starter",
        level=3,
        level_label="Step 6 · First real song",
        hands="BOTH",
        hands_path="RH → LH → Both",
        tempo_bpm=92.0,
        key_signature="C major",
        teaches="Shape a full classical theme with dotted-quarter rhythms and a moving bass line.",
        next_slug="gymnopedie-1",
        rh_measures=(
            (("E4", 1.0), ("E4", 1.0), ("F4", 1.0), ("G4", 1.0)),
            (("G4", 1.0), ("F4", 1.0), ("E4", 1.0), ("D4", 1.0)),
            (("C4", 1.0), ("C4", 1.0), ("D4", 1.0), ("E4", 1.0)),
            (("E4", 1.5), ("D4", 0.5), ("D4", 2.0)),
            (("E4", 1.0), ("E4", 1.0), ("F4", 1.0), ("G4", 1.0)),
            (("G4", 1.0), ("F4", 1.0), ("E4", 1.0), ("D4", 1.0)),
            (("C4", 1.0), ("C4", 1.0), ("D4", 1.0), ("E4", 1.0)),
            (("D4", 1.5), ("C4", 0.5), ("C4", 2.0)),
        ),
        lh_measures=(
            (("C3", 2.0), ("E3", 2.0)),
            (("G3", 2.0), ("G2", 2.0)),
            (("C3", 2.0), ("E3", 2.0)),
            (("G2", 4.0),),
            (("C3", 2.0), ("E3", 2.0)),
            (("G3", 2.0), ("G2", 2.0)),
            (("C3", 2.0), ("G2", 2.0)),
            (("C3", 4.0),),
        ),
    ),
)

EXISTING_GRADUATION = (
    {
        "slug": "gymnopedie-1",
        "order": 7,
        "title": "Gymnopédie No. 1 (Opening)",
        "composer": "Erik Satie (Public Domain)",
        "kind": "public-domain",
        "section": "graduation",
        "level": 4,
        "levelLabel": "Graduation 1 · Expressive waltz",
        "hands": "BOTH",
        "handsPath": "RH → LH → Both",
        "teaches": "Float a singing right-hand melody over slow, rolling left-hand waltz chords.",
        "nextSlug": "fur-elise",
    },
    {
        "slug": "fur-elise",
        "order": 8,
        "title": "Für Elise (Opening)",
        "composer": "L. van Beethoven (Public Domain)",
        "kind": "public-domain",
        "section": "graduation",
        "level": 4,
        "levelLabel": "Graduation 2 · Hand crossing",
        "hands": "BOTH",
        "handsPath": "RH → LH → Both",
        "teaches": "Coordinate crisp chromatic figures with alternating-hand broken-chord arpeggios.",
        "nextSlug": "bach-prelude-c",
    },
    {
        "slug": "bach-prelude-c",
        "order": 9,
        "title": "Prelude in C Major, BWV 846 (Opening)",
        "composer": "J. S. Bach (Public Domain)",
        "kind": "public-domain",
        "section": "graduation",
        "level": 5,
        "levelLabel": "Graduation 3 · Even arpeggios",
        "hands": "BOTH",
        "handsPath": "RH → LH → Both",
        "teaches": "Sustain bass voices while rolling continuous sixteenth-note arpeggios smoothly across hands.",
        "nextSlug": None,
    },
)


DIVISIONS = 4  # ticks per quarter note in MusicXML (handles 16ths and dotted eighths cleanly)


def _note_xml(pitch_name: str | None, qlen: float, staff_num: int, voice_num: int) -> str:
    dur = int(round(qlen * DIVISIONS))
    dotted = False
    if abs(qlen - 4.0) < 1e-6:
        ntype = "whole"
    elif abs(qlen - 3.0) < 1e-6:
        ntype = "half"
        dotted = True
    elif abs(qlen - 2.0) < 1e-6:
        ntype = "half"
    elif abs(qlen - 1.5) < 1e-6:
        ntype = "quarter"
        dotted = True
    elif abs(qlen - 1.0) < 1e-6:
        ntype = "quarter"
    elif abs(qlen - 0.5) < 1e-6:
        ntype = "eighth"
    else:
        ntype = "quarter"

    dot_tag = "\n        <dot />" if dotted else ""
    if pitch_name is None:
        return (
            "      <note>\n"
            "        <rest />\n"
            f"        <duration>{dur}</duration>\n"
            f"        <voice>{voice_num}</voice>\n"
            f"        <type>{ntype}</type>{dot_tag}\n"
            f"        <staff>{staff_num}</staff>\n"
            "      </note>"
        )

    step = pitch_name[0]
    octave = pitch_name[-1]
    alter_tag = ""
    if "#" in pitch_name:
        alter_tag = "\n          <alter>1</alter>"
    elif "b" in pitch_name:
        alter_tag = "\n          <alter>-1</alter>"

    return (
        "      <note>\n"
        "        <pitch>\n"
        f"          <step>{step}</step>{alter_tag}\n"
        f"          <octave>{octave}</octave>\n"
        "        </pitch>\n"
        f"        <duration>{dur}</duration>\n"
        f"        <voice>{voice_num}</voice>\n"
        f"        <type>{ntype}</type>{dot_tag}\n"
        f"        <staff>{staff_num}</staff>\n"
        "      </note>"
    )


def build_musicxml(spec: StarterPieceSpec, out_path: Path) -> None:
    measure_count = len(spec.rh_measures)
    lh_measures = spec.lh_measures or tuple((((None, 4.0),)) for _ in range(measure_count))

    lines: list[str] = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
        '<score-partwise version="4.0">',
        "  <work>",
        f"    <work-title>{escape(spec.title)}</work-title>",
        "  </work>",
        f"  <movement-title>{escape(spec.title)}</movement-title>",
        "  <identification>",
        f'    <creator type="composer">{escape(spec.composer)}</creator>',
        "    <encoding>",
        "      <software>PiLearn starter-path generator</software>",
        "    </encoding>",
        "  </identification>",
        "  <part-list>",
        '    <score-part id="P1">',
        "      <part-name>Piano</part-name>",
        "    </score-part>",
        "  </part-list>",
        '  <part id="P1">',
    ]

    bar_ticks = 4 * DIVISIONS
    for idx in range(measure_count):
        m_num = idx + 1
        lines.append(f'    <measure number="{m_num}">')
        if idx == 0:
            bpm_int = int(round(spec.tempo_bpm))
            lines.extend(
                [
                    "      <attributes>",
                    f"        <divisions>{DIVISIONS}</divisions>",
                    "        <key><fifths>0</fifths><mode>major</mode></key>",
                    "        <time><beats>4</beats><beat-type>4</beat-type></time>",
                    "        <staves>2</staves>",
                    '        <clef number="1"><sign>G</sign><line>2</line></clef>',
                    '        <clef number="2"><sign>F</sign><line>4</line></clef>',
                    "      </attributes>",
                    "      <direction>",
                    "        <direction-type>",
                    '          <metronome parentheses="no">',
                    "            <beat-unit>quarter</beat-unit>",
                    f"            <per-minute>{bpm_int}</per-minute>",
                    "          </metronome>",
                    "        </direction-type>",
                    "        <staff>1</staff>",
                    f'        <sound tempo="{bpm_int}" />',
                    "      </direction>",
                ]
            )

        for pitch_name, qlen in spec.rh_measures[idx]:
            lines.append(_note_xml(pitch_name, qlen, staff_num=1, voice_num=1))

        lines.extend(
            [
                "      <backup>",
                f"        <duration>{bar_ticks}</duration>",
                "      </backup>",
            ]
        )

        for pitch_name, qlen in lh_measures[idx]:
            lines.append(_note_xml(pitch_name, qlen, staff_num=2, voice_num=2))

        lines.append("    </measure>")

    lines.extend(["  </part>", "</score-partwise>", ""])
    out_path.write_text("\n".join(lines), encoding="utf-8")


def estimate_minutes(measures: int, hands: str, level: int) -> int:
    factor = 1.2 if hands == "RH" else 2.2
    return max(4, int(round(measures * factor + level * 2)))


def patch_existing_doc(slug: str, title: str, composer: str) -> dict:
    doc_path = DEMO_DIR / f"{slug}.document.json"
    data = json.loads(doc_path.read_text(encoding="utf-8"))
    data["meta"]["title"] = title
    data["meta"]["composer"] = composer
    doc_path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    return data


def key_label(key_obj: dict) -> str:
    fifths = key_obj.get("fifths", 0)
    mode = key_obj.get("mode", "major")
    major_names = {
        -4: "Ab", -3: "Eb", -2: "Bb", -1: "F",
        0: "C", 1: "G", 2: "D", 3: "A", 4: "E",
    }
    minor_names = {
        -3: "C", -2: "G", -1: "D", 0: "A", 1: "E", 2: "B", 3: "F#",
    }
    name = (minor_names if mode == "minor" else major_names).get(fifths, "C")
    return f"{name} {mode}"


def main() -> None:
    catalog: list[dict] = []

    for spec in STARTER_PIECES:
        xml_path = DEMO_DIR / f"{spec.slug}.musicxml"
        doc_path = DEMO_DIR / f"{spec.slug}.document.json"

        build_musicxml(spec, xml_path)
        xml_bytes = xml_path.read_bytes()
        raw = parse_musicxml(xml_path)
        builder = ScoreDocumentBuilder(
            BuildOptions(
                score_id=spec.slug,
                source_kind=SourceKind.MUSICXML,
                input_hash=hashlib.sha256(xml_bytes).hexdigest(),
                omr_engine=OmrEngine.NONE,
                target_tempo_bpm=spec.tempo_bpm,
            )
        )
        doc = builder.build(raw)
        data = json.loads(doc.model_dump_json())
        data["meta"]["title"] = spec.title
        data["meta"]["composer"] = spec.composer
        # Normalize tempo_map to the piece's steady target tempo so beginners
        # never hit a sudden 120 BPM jump on bar 2.
        data["meta"]["tempo_map"] = [[0, spec.tempo_bpm]]
        data["meta"]["target_tempo_bpm"] = spec.tempo_bpm
        doc_path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")

        hands_present = sorted({h for step in data["alignment"]["steps"] for h in step["hands"]})
        print(
            f"[starter] {spec.slug}: {data['meta']['measure_count']} bars, "
            f"{len(data['chunks'])} chunks, {len(data['alignment']['steps'])} steps, "
            f"hands={hands_present}, grade={data['difficulty']['global_grade']:.2f}"
        )

        catalog.append(
            {
                "slug": spec.slug,
                "order": spec.order,
                "title": spec.title,
                "composer": spec.composer,
                "kind": spec.kind,
                "section": spec.section,
                "level": spec.level,
                "levelLabel": spec.level_label,
                "hands": spec.hands,
                "handsPath": spec.hands_path,
                "measures": data["meta"]["measure_count"],
                "chunks": len(data["chunks"]),
                "grade": round(float(data["difficulty"]["global_grade"]), 1),
                "tempoBpm": spec.tempo_bpm,
                "keySignature": spec.key_signature,
                "estimatedMinutes": estimate_minutes(
                    data["meta"]["measure_count"], spec.hands, spec.level
                ),
                "teaches": spec.teaches,
                "nextSlug": spec.next_slug,
            }
        )

    # Fix titles on existing graduation pieces + default demo sandbox
    patch_existing_doc("demo", "PiLearn Practice Etude", "PiLearn Exercise")
    demo_legacy = DEMO_DIR / "demo-document.json"
    if demo_legacy.exists():
        legacy_data = json.loads(demo_legacy.read_text(encoding="utf-8"))
        legacy_data["meta"]["title"] = "PiLearn Practice Etude"
        legacy_data["meta"]["composer"] = "PiLearn Exercise"
        demo_legacy.write_text(json.dumps(legacy_data, separators=(",", ":")), encoding="utf-8")

    for grad in EXISTING_GRADUATION:
        data = patch_existing_doc(grad["slug"], grad["title"], grad["composer"])
        print(
            f"[graduation] {grad['slug']}: {data['meta']['measure_count']} bars, "
            f"{len(data['chunks'])} chunks, grade={data['difficulty']['global_grade']:.2f}"
        )
        catalog.append(
            {
                "slug": grad["slug"],
                "order": grad["order"],
                "title": grad["title"],
                "composer": grad["composer"],
                "kind": grad["kind"],
                "section": grad["section"],
                "level": grad["level"],
                "levelLabel": grad["levelLabel"],
                "hands": grad["hands"],
                "handsPath": grad["handsPath"],
                "measures": data["meta"]["measure_count"],
                "chunks": len(data["chunks"]),
                "grade": round(float(data["difficulty"]["global_grade"]), 1),
                "tempoBpm": float(data["meta"]["target_tempo_bpm"]),
                "keySignature": key_label(data["meta"]["key"]),
                "estimatedMinutes": estimate_minutes(
                    data["meta"]["measure_count"], grad["hands"], grad["level"]
                ),
                "teaches": grad["teaches"],
                "nextSlug": grad["nextSlug"],
            }
        )

    catalog_path = DEMO_DIR / "catalog.json"
    catalog_path.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(catalog)} pieces to {catalog_path.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
