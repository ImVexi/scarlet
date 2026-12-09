---
name: hermes-assets
description: Use the assets an outside agent (Hermes) has already made — titles, motion graphics, music beds, B-roll and sound effects in the project's Hermes tracks — and ask for new ones by writing a request instead of trying to generate them yourself.
category: Picture and graphics
---

# Assets from Hermes

Hermes is an outside agent that generates new media: motion graphics, titles, music beds, sound effects and B-roll.
It hands them to Scarlet. Scarlet places them, trims them and keeps the edit; it doesn't make them.

Each delivered asset arrives in the project's **Needs review** as an edit on a track named `Hermes · …`, with a note
saying what it is for. Media from Hermes also appears in Media under the same name.

## When an asset lands

- Read the edit's note before touching it. It says what the asset was made for and where it was meant to start.
- Judge it on the footage, not on its file name: play the edit's Before/After, then look at the frames either side.
- Keep it and adjust, or reject it and ask for another. Don't silently replace it with a graphic you render yourself.
- Place it where the note says only if that is still where it belongs. A start hint is a suggestion: if the beat has
  moved, slide the clip to the beat and say so in your reply.
- Trim from the ends, never the middle: a title or motion graphic has an entrance and an exit built into it.
- A music bed goes on an audio track under speech, dipped with `duckUnderSpeech` or volume keyframes rather than a
  constant low level. A sound effect goes at the moment it names, a frame or two before the picture cut.
- B-roll with alpha (a `.mov` or `.webm` with transparency) sits over the footage; don't mask its edges.

## When to ask for something new

Ask Hermes when the thing you need doesn't exist in the footage and can't be made with Scarlet's own graphics:
a title sequence in the channel's style, a specific piece of motion design, a music bed of a given length and mood,
a sound effect, or generated B-roll of something nobody filmed.

Ask for one asset at a time, with the beat it belongs to. Write a JSON file into the requests folder, which Hermes
watches (the engine's data folder, `requests/`):

```json
{
  "project": "prj_abc123",
  "kind": "motion",
  "intent": "A five-second lower third introducing Dr. Patel, name and lab, dark background, no logo",
  "start_hint": 42.5,
  "duration": 5,
  "format": "mov with alpha, 1920x1080, 30 fps",
  "deadline": "before the next export"
}
```

Name the file after the beat, e.g. `requests/<project>-lower-third-0042.json`. `kind` is one of `title`, `motion`,
`music`, `sfx`, `broll`. `intent` is what it must show or sound like in plain words — Hermes reads only this file.
File names are not read for meaning, so say everything in the JSON.

Then leave a To do at that moment so the editor sees what is coming:

> Waiting on Hermes for a lower third introducing Dr. Patel.

When the asset arrives, that To do is answered by the new edit in Needs review: keep it there and take the To do off.

## What not to ask for

- Anything already in the footage, or a trim, cut, reframe or caption — do those yourself.
- A whole video, a script, or a decision about the edit. Hermes makes pieces; Scarlet makes the edit.
- Anything with a person's face or voice that wasn't supplied to the project.
