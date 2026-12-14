---
title: "Brett Box"
layout: default
---

# Brett Box

A homemade drum machine. It sits on my organ and plays the sounds of old rhythm boxes from the 1960s to the 1980s. I built it this fall.

<video controls playsinline preload="metadata" poster="media/brett-box-first-jam.jpg" style="width:100%">
  <source src="media/brett-box-first-jam.mp4" type="video/mp4">
</video>

One of the first times I set it up and played along. Rough, but it works.

## What it does

- **Songs.** 105 songs on the box. Each has an A part, a B part and a fill.
- **Sounds.** Twelve kits: eleven sampled vintage drum machines (Roland CR-78 and TR-808, Linn LM-1, Ace Tone Rhythm Ace, Korg Mini Pops, KR-33 and KR-55, Hammond Auto-Vari 64, Keio Checkmate, Univox Micro Rhythmer 8, Yamaha RX-11) and one mixed kit.
- **Controls.** A song knob, a second knob for kit, tempo and swing, buttons for Play, A/B and Fill, and three pots for volume, tone and room.
- **Footswitch jack.** A/B and Fill can be played by foot, so both hands stay on the keys. Changes land on the bar line.
- **It remembers** the last song, the songs I like, and the tempo and kit I set for each one.

## Inside

![Inside the box during the build: the lid with the pots and screen, the board with the microcontroller and DAC](media/brett-box-inside.jpg)

- RP2040-Zero microcontroller
- PCM5102 I2S DAC for the audio
- 0.96" OLED screen, two rotary encoders, three buttons, three pots
- Black ABS project box, about 19 × 14 cm

![Circuit schematic](media/brett-box-schematic.svg)

## How songs get on it

I pick and edit rhythms in a small web editor on my laptop. Songs are saved as plain JSON files, a script turns them into C code, and the box is reflashed over USB.

## Where the sounds and rhythms come from

- Sounds: free sample packs of the original machines from the [KB6 Samples Archive](https://samples.kb6.de/), [Boxed Ear](https://boxedear.com/free.html) and MusicRadar.
- Rhythms: classic drum machine rhythms, [Pocket Operations](https://shittyrecording.studio) by Paul Wenzel (CC BY), [drum-patterns.com](https://drum-patterns.com/), and some new ones.
