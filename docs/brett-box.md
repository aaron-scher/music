---
title: "Brett Box"
layout: default
---

# Brett Box

A homemade drum machine. It sits next to my organ and plays the sounds of vintage drum machines. Both hands stay on the keys: a footswitch changes parts and fires fills, and every change lands on the bar line.

## What it does

- **Songs.** Each song has an A part, a B part and a Fill. There are 105 on the box.
- **Kits.** Twelve, mostly vintage drum machines: Roland CR-78 and TR-808, Linn LM-1, Ace Tone Rhythm Ace, Korg Mini Pops, KR-33 and KR-55, Hammond Auto-Vari 64, Keio Checkmate, Univox Micro Rhythmer 8, Yamaha RX-11.
- **On the panel.** Song knob, a knob for kit, tempo and swing, Play, A/B, Fill, and three pots: volume, tone, room.
- **It remembers.** The last song played, songs I like, and each song's tempo and kit.

## Inside

- RP2040-Zero microcontroller
- PCM5102 I2S DAC
- 0.96" OLED, two rotary encoders, three buttons, three pots
- Footswitch jack (TRS): tip = A/B, ring = Fill
- Black ABS project box, 190 × 140 × 46 mm

## How songs get on it

I write songs in a small web editor on my laptop. They are saved as plain JSON files, a script turns them into C code, and the box is reflashed over USB.
