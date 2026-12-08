# BYTE game helper (optional)

Games do **not** need to know about BYTE. Any HTML game runs as it is.

When a game is played inside BYTE, a small helper (`public/game-api.js`) is put in
front of the page as it is served. It is never written into the stored file and
never included in downloads. It gives the player bar real control over sound,
an FPS reading, and error reports for the owner dashboard. It adds no drawing
layer; the game renders straight to the browser.

## What works with no changes to the game

| Player control | How |
|---|---|
| Volume, mute | One master gain over every `AudioContext`, and a multiplier over every `<audio>` / `<video>` / `new Audio()`. The game's own volume settings keep working on top. |
| Reload | Loads the game again. |
| Fullscreen, fit, 1:1, fill | Done by the player around the game. |
| FPS | Counts the frames the browser gives the page. Off until the visitor turns it on. |
| Errors | Uncaught errors and failed files are reported (first five) and listed in the dashboard. |

Pause and Restart buttons are shown **only** if the game registers for them below.
BYTE does not fake them.

## Optional API: `window.BYTE`

Present only when the game runs inside BYTE, so always check for it.

```js
if (window.BYTE) {
  BYTE.onPause(() => game.pause());        // shows the Pause button
  BYTE.onResume(() => game.resume());
  BYTE.onRestart(() => game.reset());      // Restart resets in place instead of reloading
  BYTE.onVolume((volume, muted) => {});    // optional: volume 0..1
  BYTE.ready();                            // optional: hide the loading screen now
}
BYTE.version   // 1
BYTE.volume    // 0..1      BYTE.muted / BYTE.paused   // booleans
```

BYTE also pauses the game (if it registered) when its tab is hidden.

## Size

Set a width and height in the dashboard for games made for one resolution. The
game then always gets exactly that size to draw at; "Fit" scales the finished
picture and "1:1" shows it unscaled. With no size set the game fills the area
and should follow `window.innerWidth` / `innerHeight`.

## Where a game runs

- Its own address (`<game-id>.localhost:8902`, or `<game-id>.` under a wildcard games domain), not BYTE's and not the dashboard's.
- In a sandboxed frame: scripts, pointer lock, fullscreen, gamepad. No pop-ups,
  no navigating the BYTE window, no access to the visitor's bookmarks or settings.
- Each game has its own address under the games one, so its saved data is its
  own. (If the server is reached by plain IP, games share one address: prefix
  your save keys with the game's name to be safe.)
- `SharedArrayBuffer` (some threaded engine exports) is not available.

## Download eligibility

A Download button appears for a game only when all of these hold:
it is published, it was uploaded as one HTML file, and that file needs nothing
else (no other files, no network). Files BYTE cannot be sure about stay
play-only until the owner runs the offline check in the dashboard and it comes
back clean. The download is the original upload, byte for byte.
