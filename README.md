# TagDeck

> **Unfinished work in progress. Fork it and play.**
> This is a working prototype, not a finished app. Some screens are half built, there are rough edges and lint errors, and nothing is signed or packaged. It's shared so other DJs and builders can pick it up, learn from it, or take it somewhere new.

TagDeck is a desktop library manager for DJs. It scans the music on your drives, reads and fixes tags, and helps you turn playlists into Serato crates.

It started as the "library hub" of Groovix, a planned suite of DJ tools.

## What it does (or tries to)

- **Library**: scan folders and external drives into a fast, searchable table (one SQLite `library.db` per drive). Edit tags and write them back to the files (ID3).
- **Scrape and Match**: paste a Spotify playlist, match its songs against your library, see what's missing.
- **Crates**: build crates and write them to Serato. Import / export crate manifests.
- **Duplicates**: find the same song in more than one place.
- **Drives**: set up a blank drive for Serato, back up, clone and sync drives.
- **Serato history**: import `history.csv`, rate recent plays, group plays by event.
- **Inspiration and Trending**: starter lists of public Spotify playlists (links only; run the refresh scripts to fill in the songs).
- **Rename, bulk edit, edit history with undo, reports (CSV), analytics.**
- Optional lookups from Last.fm and Setlist.fm (bring your own free API keys).

**No API keys ship with the app.** For Scrape / Match, make a free [Spotify app](https://developer.spotify.com/dashboard) and paste its Client ID and Secret into Settings (Discogs keys too, for autofill). They are saved only on your computer.

## Stack

- **Shell:** Tauri 2 (Rust): file scanning, tag writing, Serato import, file operations
- **UI:** React 19 + TypeScript, Vite, Tailwind CSS 4, Motion, TanStack Table + Virtual, Zustand
- **Data:** SQLite through `tauri-plugin-sql`
- **Tests:** Vitest

Made on a Mac. Tauri can build for Windows and Linux too, but that hasn't been tried.

## Run it

You need [Node 20+](https://nodejs.org) and [Rust](https://rustup.rs) (plus the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS).

```bash
git clone https://github.com/seattledanny/tagdeck.git
cd tagdeck
npm install
cp .env.example .env.local   # optional: add Last.fm / Setlist.fm / Spotify keys
npm run tauri:dev            # opens the desktop app
```

Other commands:

```bash
npm run dev          # UI only in a browser (most features need the Tauri shell)
npm test             # unit tests
npm run build        # type-check + build the UI
npm run tauri:build  # build a desktop app bundle (unsigned)
npm run refresh:inspiration   # fill the Inspiration lists from Spotify (needs Spotify keys)
npm run refresh:trending      # same for the Trending row
```

## Where things are

```
src/              React UI (views/, components/, lib/)
src-tauri/src/    Rust commands: scanner, tag writer, Serato history import, file ops
scripts/          Spotify refresh scripts for the Inspiration / Trending lists
```

Your library lives in `<drive>/_Groovix/library.db` on each drive (older setups: `~/Library/Application Support/Groovix/TagDeck/`). Nothing is uploaded anywhere.

## Known rough spots

- `npm run lint` reports errors. One test expects 12-16 starter playlists and there are more.
- No code signing or auto-update.
- Some screens (Community crates, Events, Analytics) are early sketches. Community crates has no catalog yet.

## License

MIT. See [LICENSE](LICENSE). Not affiliated with Serato, Spotify, Last.fm or Setlist.fm.
