# JYO Team Substitution Planner

A free, no-login web app that helps JYO basketball coaches plan substitutions and even out playing time across the season (a playing time equalizer). No AI needed: it runs entirely in the browser on phones, Chromebooks and laptops.

## What coaches do
1. **Team & rules** (once): enter the roster, positions, optional 1 to 3 skill ratings, and optional rules (always-on-court groups, starters, pairs to keep apart).
2. **Game day**: pick the format (7 Min Quarters, 9 Min Quarters, 20 Min Halves or Other), tap anyone who is out, then **Plan the rotation**.
3. Save the lineup card as a photo, copy it as text, or print it. The game is saved to the **Season** tab automatically.
4. After the game, mark anyone who played a stint more or less than planned. Players who are behind get extra stints first.

## Privacy
Each coach's roster and season history are stored only in their own browser (localStorage). Nothing is sent to a server.

## For maintainers
- `src/engine.js`: the rotation search (equal stints, no back-to-back sits, rule groups, position fit, lineup balance).
- `src/ui.html`: the page. `python3 build.py` inlines the engine to make `index.html`, which GitHub Pages serves.
