# Fathom

Fathom is a browser-only bioluminescent deep-sea maze chase. You guide a glowing forager through a dark tile maze, graze plankton, reveal corridors with light and sonar, and survive three hunters with different senses: Lanternjaw tracks brightness, Gloamfin tracks sound, and Flarefish hunts in its flare.

## Install

```bash
npm ci
```

## Development

```bash
npm run dev
```

Open the printed local URL in a browser. The game is keyboard-only and runs with no backend or credentials.

## Production Build

```bash
npm run build
```

The static site is emitted to `dist/` with page-relative asset URLs, so it can be served from any base path.

## Controls

- Move: arrow keys or `W` `A` `S` `D`
- Sonar pulse: `Space`
- Ink cloud: `Shift`
- Pause: `Esc` or `P`
- Mute: `M`
- Menus: `Up` / `Down` or `W` / `S`, confirm with `Enter` or `Space`, back with `Esc`
- Debug overlay: backtick

## Debug API

The browser exposes `window.__fathom` with the required deterministic automation surface: `reset`, `step`, `setAutoStep`, `snapshot`, setup helpers, and keyboard injection helpers. `step(ticks)` advances the same fixed 120 Hz simulation used during normal play.
