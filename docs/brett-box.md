---
title: "Brett Box"
layout: default
---

# Brett Box

A homemade drum machine. It sits on my organ and plays the sounds of old rhythm boxes from the 1960s to the 1980s. I built it this fall.

<video controls playsinline preload="metadata" poster="media/brett-box-first-jam.jpg" style="width:100%">
  <source src="media/brett-box-first-jam.mp4" type="video/mp4">
</video>

This is one of my first times playing with it. I'm a little off the beat; I'll update the video.

## The problem

- Vintage rhythm machines are expensive and hard to find.
- I don't like programming drum patterns by hand, step by step with buttons.
- I don't want to be tied to one company's software and drum kits.
- I wanted foot pedals, so I can change parts of a song while both hands stay on the keys.

## What I built

All the programming happens in software on my laptop. AI reads rhythms from books and websites and turns them into patterns in seconds, so there's no manual entry. The ones on the box so far come from two PDF books, *260 Drum Machine Patterns* and [Pocket Operations](https://shittyrecording.studio) by Paul Wenzel, and from [drum-patterns.com](https://drum-patterns.com/). I can still make my own rhythms in the [studio](studio/) and load them onto the box.

The box itself is just a small microcontroller (an RP2040 board, programmed with Arduino) and an audio DAC, so no sound is fixed in hardware. Right now it plays samples of vintage drum machines, but it can use any drum kit, play any sample, or become a completely different drum machine. The kits, the rhythms, the controls and the effects are all code I can change.

On the box I just play. Each song has parts (A, B and a fill). The next step is the foot pedals, so I can switch between parts with my feet. That leaves room to be creative: songs with different parts, in any drum kit.

## Made with AI

Part of the point was to see how far AI could take a hardware project. I used it (Claude) at every step, not just for the code:

- **Parts list and shopping.** It wrote the bill of materials, compared Czech electronics shops on price and stock, and made the shopping carts I ordered from.
- **Design.** Every hole, height, pin and wire is kept in one file. From it the AI drew the schematic, the pinouts and the box layout, and checked the clearances inside the box.
- **Build.** It made a step-by-step build guide for my iPad and full-size paper templates for marking the holes in the box.
- **Code.** It wrote the firmware on the box and the studio on my laptop.
- **Rhythms.** It read the rhythms out of the PDF books and websites and turned them into patterns.

## What it does

- **Songs.** 105 songs on the box. Each has an A part, a B part and a fill.
- **Sounds.** Twelve kits: eleven sampled vintage drum machines (Roland CR-78 and TR-808, Linn LM-1, Ace Tone Rhythm Ace, Korg Mini Pops, KR-33 and KR-55, Hammond Auto-Vari 64, Keio Checkmate, Univox Micro Rhythmer 8, Yamaha RX-11) and one mixed kit.
- **Controls.** A song knob, a second knob for kit, tempo and swing, buttons for Play, A/B and Fill, and three pots for volume, tone and room.
- **Footswitch jack** for the foot pedals (next step): A/B and Fill by foot, so both hands stay on the keys. Changes land on the bar line.
- **It remembers** the last song, the songs I like, and the tempo and kit I set for each one.

## Inside

![Inside the box during the build: the lid with the pots and screen, the board with the microcontroller and DAC](media/brett-box-inside.jpg)

Lots of WIRES! They connect everything mounted on the box (the buttons, LEDs, potentiometers, the OLED and the encoders) to the DAC and the microcontroller on the board. This is just a fun project, so I didn't bother making neat bundled wire harnesses. It works fine.

- RP2040-Zero microcontroller
- PCM5102 I2S DAC for the audio
- 0.96" OLED screen, two rotary encoders, three buttons, three pots
- Black ABS project box, about 19 × 14 cm

![Circuit schematic](media/brett-box-schematic.svg)

## How to program the rhythm box

Plug it into a computer over USB-C. I pick and edit rhythms and make songs in a small web editor on my laptop (the studio). Songs are saved as plain JSON files, a script turns them into C code, and "Send to box" reflashes the box over the cable.

Here is the application: [Studio](studio/). It has all the songs, rhythms and sounds. Pick a song and press Space to play. Changes you make stay in your browser.

## Where the sounds and rhythms come from

- Sounds: free sample packs of the original machines from the [KB6 Samples Archive](https://samples.kb6.de/), [Boxed Ear](https://boxedear.com/free.html) and MusicRadar.
- Rhythms: the book *260 Drum Machine Patterns*, [Pocket Operations](https://shittyrecording.studio) by Paul Wenzel (CC BY), [drum-patterns.com](https://drum-patterns.com/), and some new ones.
