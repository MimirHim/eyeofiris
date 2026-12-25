# eye-disc

A 3D holographic eye-disc plate — Vite + React + TypeScript + three.js
(react-three-fiber + drei), styled with Tailwind CSS 4. The disc shows a
real extracted ink texture and a pale pink-lavender sleeve, rendered as an
archival plate. The disc rotates continuously and never rests.

## Run it

1. Unzip the folder.
2. Install the stack's runtime: [Node.js](https://nodejs.org) (20+) or
   [Bun](https://bun.sh).
3. Install dependencies with the stack's standard command:
   - `bun install` (uses the bundled `bun.lock`) — or
   - `npm install` / `npm ci` if you prefer npm.
4. Start the stack's local dev server: `bun run dev` (or `npm run dev`).
5. Open the local URL it prints (usually http://localhost:5173).

The project has to run through the dev server, because opening the HTML
file straight from the file system won't load the textures.

iPhone tilt only works over a secure (HTTPS) connection.

## Assets

Everything in `assets/` loads by relative path; no network requests are
made after dependencies have installed, so the project runs fully
offline.

| File | Role |
| --- | --- |
| `assets/eye-ink-4096.png` | The disc face: the real extracted ink layer (thresholded halftone dots from the source print), 4096px, spindle hole centred. |
| `assets/eye-source.img` | The untouched original 2048px source print, kept as provenance. |
| `assets/favicon.svg` | Favicon. |

There are no image placeholders left to replace: the sticker on the sleeve
and the soft sleeve shadow are drawn procedurally in
`src/three/textures.ts`, not loaded as images.

## Provenance scripts (optional)

`scripts/extract-eye.mjs` rebuilds `assets/eye-ink-4096.png` dot-for-dot
from `assets/eye-source.img` (`bun run extract`); `scripts/verify-eye.mjs`
re-checks the output against the source (`bun run verify`). Neither is
needed to run the scene — the finalized texture ships in `assets/`.
