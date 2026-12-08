# BYTE launcher for unpkg

One page (`index.html`): completely black until the first click, then the home page from BYTE's server. Its "Open another application" button opens BYTE full-window in this same page; the browser Back button goes black again. Published as an npm package,
it opens at `https://unpkg.com/<package-name>@<version>/index.html`.

BYTE itself still runs on its own server; this page is only a doorway to it. It needs the
BYTE version with the "embedded cookie" change (the community update) to be live, or sign-ins
in Server rewrite mode will not hold inside the frame.

## Publish (you do this, with your own npm account)

1. Make a free account at <https://www.npmjs.com/signup> if you have none.
2. The name in `package.json` is `byte-launcher` (free on npm on 2026-11-22). If npm refuses it, pick another and change it there.
3. In this folder:

   ```bash
   cd unpkg
   npm login
   npm publish --access public
   ```

4. Open `https://unpkg.com/<your-name>@1.0.0/index.html`. The first load can take a minute.

To change the page later: edit it, raise `"version"` (1.0.1, …), `npm publish` again. A published
version can never be changed, and after 72 hours it cannot be removed either.

## Good to know

- Everything in the package is public, including BYTE's address in `index.html`.
- Settings, bookmarks and tabs are kept separately from the ones at BYTE's own address,
  because browsers keep storage per outer site.
- npm and unpkg are other people's services with their own rules. Either can remove a package
  or stop serving HTML pages; this page is not something to rely on.
- Not tried on the real unpkg.com yet (nothing has been published). Tested locally by serving
  this page from a different site than BYTE.
