# JanissaryBattles

The page uses a local, ad-free game bootstrap, runtime, and project data.
The advertising script, embedded ad SDK, More Games button, introductory
promotion, website banners, and promotional links have been removed. The SDK's event interface
remains in place so the game can continue without waiting for advertisements.
Game images, audio, physics, and supporting scripts still load from the
existing CDN; an internet connection is required.

The local files are based on the versions the original page loaded from
`yrgen73/janibatt`:

- `scripts/main.js`: `2be2779d6614a2a81660ba5a02fdded10d3ec337`
- `scripts/c3runtime.js`: `e4f1f41eabd5fe0fdbe9b03eb6ac3a5e4bfe5807`
- `data.json`: `d95f65ea762067b654c325de7739d401f844d37a`

Serve this directory with a local HTTP server to run the game.

The local `scripts/pointer-controls.js` keeps mouse, trackpad, and touch drags
captured on the game canvas and prevents browser drag-and-drop from interrupting
catapult aiming. Pull back and down, then release to fire.

On the title screen and in the main play menu, use **Select games** to choose
which games the Play button can pick. At least one game must stay checked. Choices are saved
in browser storage and apply to subsequent rounds. Selecting one game allows
repeated play; selecting several avoids immediately repeating the last game.

`scripts/game-selection.js` supplies the checkbox menu and the native picker's
game pool. Its hook replaces the original weighted choice in
`scripts/c3runtime.js`. The original reroll loop in `data.json` is removed so
a single selected game can repeat without trapping the picker in a loop.
