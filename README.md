# BYTE

A browser that lives in a web page: tabs, address bar, back/forward, bookmarks, themes,
a games library and a soundboard. Every page is fetched through the server you run it on.

This is the public, self-hosted version. It contains no accounts, keys, games or theme videos:
you add your own.

**Easiest way to set it up:** send the prompt in [`Connect_to_server_AI_PROMPT.md`](Connect_to_server_AI_PROMPT.md)
to an AI coding assistant. It gets the newest code, asks where you are hosting it, and walks you through the rest.

## Run it on your own computer

Needs Node.js 20 or newer.

    git clone <this repository> byte && cd byte
    npm ci --ignore-scripts
    node scripts/patch-engine.js              # after every npm ci
    node server.js                            # http://127.0.0.1:8900
    node scripts/set-owner-password.js        # once: password for the Games dashboard (http://127.0.0.1:8901/admin/games)
    node --test                               # server tests (use a throwaway local site)

`scripts/start.sh` does the same as `node server.js` (`--detach` runs it in the background).

## Run it on a server

1. Give BYTE **its own hostname** (for example `byte.example.com`) and a second one for games
   (`*.games.example.com` or `other.byte.example.com`). Every site opened in BYTE shares BYTE's
   address in the visitor's browser, so never serve it from a hostname that also hosts accounts
   or other apps.
2. Put HTTPS in front of it. The Full engine needs https. `deploy/byte.caddy` is an example for Caddy,
   `deploy/byte.service` an example systemd unit, `deploy/byte.env.example` the optional settings.
   Replace `byte.example.com`, the `byte` user and the paths with your own.
3. Set `PROXY_PASSWORD`. The server refuses to listen on anything but localhost without it,
   because an open proxy on the internet gets abused quickly.
4. Keep the owner dashboard (port 8901) private: reach it over SSH (`ssh -L 8901:127.0.0.1:8901 you@server`)
   or a private network. `scripts/secure-dashboard.sh` sets that up with Tailscale Serve.

The other files in `deploy/` (`stage.sh`, `push.sh`, `install-on-server.sh`, `doctor.sh`) are the
scripts this project's own server is updated with. They are examples: read them before running them.

You are responsible for what your copy is used for, for the games and media you add to it, and for
the rules of your host and network.

| Env | Meaning |
|---|---|
| `PORT` / `HOST` | Where to listen. Default `127.0.0.1:8900`. |
| `PROXY_PASSWORD` | Login password. Required for any `HOST` other than localhost; the server refuses to start as an open proxy. |
| `ALLOW_PRIVATE=1` | Tests only. Lets the proxy reach LAN and loopback addresses. |
| `ADMIN_PORT` / `ADMIN_HOST` | Owner dashboard. Default `127.0.0.1:` `PORT+1` (8901). `ADMIN_HOST=0.0.0.0` opens it to the local network (private client addresses only; plain http, so use a trusted network or put HTTPS in front). |
| `ADMIN_GAMES_ORIGIN` | https address previews are framed from when the dashboard is opened through `ADMIN_ORIGIN`. Set by `scripts/secure-dashboard.sh` (private HTTPS through Tailscale Serve; never Funnel). |
| `GAMES_HOST` | Where the games port listens. Default `HOST`. Set it with `ADMIN_HOST` so previews load on other devices. |
| `GAMES_PORT` | Where game files are served. Default `PORT+2` (8902). `0` turns the separate address off; games then run in an opaque sandbox on the main address. |
| `GAMES_ORIGIN` / `ADMIN_ORIGIN` | Public addresses of those two, when behind a reverse proxy. Use a wildcard for games (`https://*.games.example.com`, with wildcard DNS and certificate) so every game gets its own address and its own saved data. |
| `GAMES_WISP` | A wisp server (`wss://wisp.example.com/`) that carries what games ask of **other** servers: `fetch`, `XMLHttpRequest` and `WebSocket`. Empty (the default) = games connect directly, as before. A game's own files, `localhost`, and things loaded by tags (`<img>`, `<script src>`), by workers or by `EventSource` are not affected. Requests carry no cookies. If the wisp server does not answer, games go direct. Check: `scripts/check-game-wisp.py`. |
| `BYTE_DATA` | Where games and the owner password hash live. Default `./data` (not in git). |
| `GAME_MAX_UPLOAD_MB`, `GAME_MAX_UNPACKED_MB`, `GAMES_MAX_TOTAL_GB` | Upload limits. Defaults 512 MB, 2048 MB, 50 GB. |

## Pages
- `/` the launcher (black until clicked, then a new about:blank tab with the home page, then BYTE).
- `/__byte/home` the home page shown in the launcher (`public/landing.html`: change it to your own).
- `/apps` application directory. BYTE is listed first and labelled as a proxy browser.
- `/browse` BYTE itself. Old `/?url=` links redirect here.

## Games
- Visitors: `byte://games` (gamepad button in the toolbar, Alt+G, or the Games pill on a new tab). Search, sort, categories, favorites, recently played, featured. `byte://play/<id>` is the player.
- Owner: `http://127.0.0.1:8901/admin/games`. Sign in with the owner password. Drop `.html` or `.zip` files; they arrive as drafts. Edit, set a thumbnail, pick the start page, preview, then Publish.
- Bulk: one `.zip` with a folder per game. Folder name = title, a picture in the folder = thumbnail, `source.txt` in the folder = where the game came from (owner-only note).
- **Only the owner can change anything.** Every write goes through the dashboard address, needs the signed-in token (kept in the tab's memory, never a cookie, never in the main site's code) and is checked on the server. The public site has read-only routes for published games only.
- Uploaded games are treated as untrusted: they are served from their own address in a sandboxed frame, archives are validated before anything is unpacked (`zip.js`), and play links are signed and expire.
- Download appears only for published single-file games that need nothing else; see `docs/GAME-API.md`.
- Tests: `node --test` (includes hostile archives).

## Internal pages
`byte://games`, `byte://play/<id>`, `byte://apps`, `byte://about`, plus shortcuts that open existing UI: `byte://new-tab`, `byte://settings`, `byte://themes`, `byte://bookmarks`, `byte://history`. Unknown `byte://` addresses show a small "no such page" screen.

## Interface
- One Liquid Glass toolbar (tabs, address bar, bookmarks). Tabs drag to reorder; + sits after the last tab.
- Floating settings button (bottom right) opens Settings with a genie-style animation.
- Settings: theme (14, with live preview before applying), **Liquid Glass** on/off, **Background** animated or still, **Search engine**. All in `localStorage['byte:settings']`; defined in one place, `Settings.defs` in `ui.js`. The applied theme's colours are cached in `localStorage['byte:theme']` so `boot.js` can paint them before first render.
- Bookmarks: bar, home tiles, manager (menu → Bookmarks), folders, drag to reorder, Undo. `localStorage['byte:bookmarks']`.
- Shortcuts: Alt+D address bar, Alt+T new tab, Alt+W close tab, Alt+B bookmark, Esc closes menus and panels.
- `prefers-reduced-motion` turns off the startup animation, videos and other motion.

## Themes
- `themes.json` lists the themes: id, display name, the file name of the original clip (`source`), accent colours, light/dark.
- **The background videos are not in this repository** (they are licensed footage). Without them BYTE shows each theme's colours on a plain background.
- To add your own: put clips you have the right to use in a folder, name them in `themes.json`, and run `SRC=<folder> scripts/build-themes.sh` (needs ffmpeg). It makes `media/themes/<id>/` (`loop.mp4`, `preview.mp4`, `poster.jpg`, `thumb.jpg`, `soft.jpg`). `media/` is in `.gitignore`.
- `/theme/<id>/<file>` serves only those five file names for listed ids, only to signed-in sessions.

## Two browsing modes

**Full** (the default) uses [Scramjet](https://github.com/MercuryWorkshop/scramjet) 2.1.0.
A service worker in the visitor's browser rewrites pages *and their scripts*, so
sites see their own address. All traffic goes over the `/wisp/` WebSocket to this
server and leaves from here. Its page bundles load only when the first web page
opens. Needs a secure address (https, or localhost).

**Server rewrite** uses the built-in `/p/` engine in `server.js`: the server rewrites
HTML and CSS and a smaller browser script (`public/client.js`) patches pages. Choose it
in Settings > Engine > Browsing mode. It works on plain HTTP and never loads either
Full bundle. It is also what a tab falls back to when Full cannot start on a device.

Site sign-ins in Server rewrite. A page shown through `/p/` runs on BYTE's address,
and a script cannot be given another one, so a site that builds "come back to
`<my address>/callback`" for a sign-in request builds it from BYTE's address and the
sign-in server refuses it (NVIDIA: `invalid redirect_uri`). Three things make these
flows work without Full:
- **The server puts the site's own address back** in the query and in small text
  bodies of outgoing requests: `<byte>/p/https://site/x` becomes `https://site/x`,
  `<byte>/x` becomes `<the page's site>/x`, in the encoding it arrived in (`unproxy`
  in `server.js`). The sign-in server receives exactly what it would from the real
  site, and its answer comes back through the proxy as any redirect does.
- **Pop-ups are BYTE tabs that stay connected**: `window.open` returns the new tab's
  window, the new page has `opener`, and it can close itself. Messages between the
  two are checked against the real sites (a message for `https://site` only reaches
  a window showing that site, and the receiver sees the sender's real site).
- **A tab's page looks top-level** to the site (`frameElement` is null, `parent` is
  itself) and `document.referrer` is the real previous page.

GeForce NOW uses the selected mode like any other site. `scripts/check-server-rewrite.py
--geforce` checks, signed out, that Get In reaches NVIDIA's sign-in form in a Server
rewrite tab. The tab menu of a GeForce NOW tab has "Open GeForce NOW on NVIDIA's site"
as a way out if sign-in or play does not work inside BYTE.

What Server rewrite still cannot do (Full can): `location.origin`/`location.href` read
by a page are BYTE's address (only what is *sent* is corrected), all sites share one
browser storage area (localStorage, IndexedDB) because they share BYTE's address, and
service workers are off. A site that checks its own address in script, or signs
requests with it, can still fail.

Files: `server.js` (both engines' server side, routes), `public/ui.html` + `ui.css` + `ui.js` (BYTE), `public/boot.js` (theme before first paint), `public/launcher.html` (home page: black until clicked, then the app launcher; made from `unpkg/index.html` by `scripts/build-launcher.js`), `public/landing.html` + `apps.html` + `site.css` (home page and application directory),
`public/sw.js` + `public/full.js` (Full engine glue), `public/client.js` (Lite).

Our own fixes on top of Scramjet, all in `sw.js` / `full.js` / `ui.html`:
- Cookie deadlock: a stylesheet or script that sets a cookie froze the page (Wikipedia). `full.js` calls `startMessages()` early.
- Stray addresses built from `document.baseURI` are redirected to the real file (`recover` in `sw.js`).
- Blob workers revoked immediately are kept alive long enough to start.
- Media-session artwork is fetched through the server.
- The tunnel connection object is kept for the page's life, or the shared worker dies mid-load.
- The address bar holds focus while typing (GeForce NOW grabs it back otherwise).

## Community features


- `byte://report`: built-in bug reporter. The owner reads reports at `/admin/community` on the owner port.
- Game favorites with their own section in the library; `byte://favorites`.
- Tabs come back after a reload or a restart of the browser (Settings > Start-up to turn off).
- Keyboard shortcuts (listed on `byte://about`) and a full screen button for the page.
- `byte://changelog` and a small "what's new" notice. Release notes are written in one file,
  `public/releases.json`; its first entry is the BYTE version.
- `byte://status`: live checks of the server, both engines, games and bug reports.
- `byte://domains`: custom domains (BYOD), **off by default**. Owner's guide: `docs/BYOD_SETUP.md`.
  Discord announcement bot in `byod-bot/`: `docs/BYOD_DISCORD_BOT_SETUP.md`.

- The home page (`/`) is a launcher: completely black with a blank browser tab until clicked, then the
  home page in a new about:blank tab, then black once more, then BYTE, all in that one tab. At a public address a
  typed `/browse` lands there too. The same page is published to unpkg from `unpkg/` (after changing
  `unpkg/index.html` run `node scripts/build-launcher.js`, which makes `public/launcher.html` from it).
- Alt+H (or the menu) hides BYTE behind a black screen until a click or key press.

Browser checks (need Python with Playwright and Chrome; they start their own test server):

```
python3 scripts/check-fixes.py
python3 scripts/check-community.py    # add a part name to run one: report favorites session keys updates status domains
```

## Engine backup copy (optional)
If your server's engine files sometimes do not reach visitors, a second copy can live on Cloudflare R2:
put `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in `~/.config/byte/r2.env`, run
`node scripts/upload-engine-backup.js`, and set `ENGINE_BACKUP` in `public/ui.js` to the bucket's public address.
It is off (empty) by default.

## Limits
- Each game gets its own address (and so its own saved data) on localhost or with a wildcard `GAMES_ORIGIN`. Reached by plain IP, games share one address.
- Games needing `SharedArrayBuffer` are not supported.
- The search site may show its own are-you-human check to proxy traffic. It is shown as is.
- **WebRTC is not proxied.** Game and call streams (GeForce NOW gameplay, Discord voice) go straight from the visitor's device to the service. Pages, sign-in and menus go through the server.
- No bot-detection evasion. Sites that refuse proxy traffic (Reddit does) stay refused; a captcha is shown to the person to solve.
- Private, loopback and link-local addresses are refused by both engines.
- Server rewrite (Lite) cookies live in server memory, so a sign-in made there ends when BYTE restarts; Full engine cookies live in the visitor's browser.
- All sites share the proxy's origin in the browser. Serve it on its own hostname, never one that hosts other apps.
- Scramjet, epoxy and libcurl transports are AGPL-3.0: if this is offered to other people over a network, the source must be offered too.

## License
See `LICENSE`. BYTE depends on Scramjet and the epoxy and libcurl transports, which are AGPL-3.0.
