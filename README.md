# TuneRoom — Synchronized Listening Rooms

TuneRoom is a full-stack synchronized music listening room web application where friends join a virtual room and listen to the exact same beat at the exact same moment. Play, pause, seek, repeat, and skip stay synchronized in real time across devices using a server-authoritative WebSocket clock and drift correction.

**Live Preview:** https://ais-pre-wlv7rzj7y2stlqvfglkhfy-988958422357.asia-east1.run.app

## Features

- **Synchronized Playback Engine**: Server-authoritative playback state (`isPlaying`, `positionSec`, `updatedAtMs`, monotonic sequence number) with WebSocket `sync:ping` / `sync:pong` clock-offset calibration and smooth playback-rate drift correction (`±350ms` tolerance).
- **Late Joiners & Reconnection Recovery**: Joining late, refreshing mid-song, or recovering from network drops jumps straight to the live beat.
- **Auth, Guest Join & Profile**: Secure account registration and login (`scrypt` salted password hashing + HMAC-SHA256 tokens), `HttpOnly` session restoration, instant Guest Join, and customizable member profiles.
- **Rooms Dashboard (`My Room`, `Public Room`, `Join by Code`)**: Create public or private rooms with custom studio backgrounds, unique codes (`TR-XXXX`), and shareable invite links (`/room/TR-XXXX`).
- **Music Explore & Multi-Language Search (`/music`)**: Search and preview tracks across Telugu, Hindi, Tamil, Malayalam, Kannada, English, and Instrumental catalogs, save favorite tracks, and queue songs directly into an active room.
- **Collaborative Queue & Repeat**: Add tracks from the Studio Library (streamed as stereo PCM WAV with HTTP `206` byte-range seeking), searched catalog tracks, or custom audio URLs; upvote, downvote, reorder, repeat, and remove tracks with automatic skip on load failures.
- **Host Controls & Automatic Handoff (`/settings`)**: Hosts can lock/unlock rooms, mute/unmute chat, toggle playback permissions (`Everyone` vs `Host Only`), change room backgrounds, transfer host ownership, remove members, or delete rooms. Disconnecting hosts trigger an 8-second refresh grace period followed by automatic handoff.
- **Live Chat & Floating Reactions**: Real-time chat with system announcements, rate limiting, and animated floating emoji reactions (`🔥`, `❤️`, `🎧`, `✨`, `🙌`, `🎶`).

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite, Lucide Icons
- **Backend**: Node.js 22, Express 4, `ws` WebSockets, `node:sqlite` (SQLite in WAL mode)
- **Audio Streaming**: Server-synthesized stereo PCM WAV endpoints with HTTP `Range` support + iTunes catalog preview integration

## Application Routes

| Route | Description |
| :--- | :--- |
| `/` | Landing / Home page |
| `/login`, `/register` | Member sign-in, registration, and instant guest access |
| `/dashboard` | Listening Rooms dashboard (`Join by Code`, `My Room`, `Public Room`) |
| `/music` | Multi-language song search, preview player, and saved tracks |
| `/create` | Create a new listening room with studio background presets & starter tracks |
| `/room`, `/room/:code` | Live synchronized Main Room (player, queue, members, chat, reactions) |
| `/settings`, `/room/:code/settings` | Host-only Room Settings & host profile controls |
| `/profile` | User profile, bio, avatar color, and guest-to-member upgrade |

## Demo Login Credentials

Seeded automatically on server startup:

| Role | Email | Password |
| :--- | :--- | :--- |
| Host (`Late Night Analog`, `Velvet Jazz Session`) | `alex@tuneroom.app` | `TuneRoomDemo1!` |
| Host (`Nordic Ambient & Study`) | `maya@tuneroom.app` | `TuneRoomDemo2!` |
| Member | `sam@tuneroom.app` | `TuneRoomDemo3!` |

Pre-seeded public room codes: `TR-2048`, `TR-5190`, `TR-7731`.

## Local Setup & Run

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables (optional for local dev)
cp .env.example .env

# 3. Start full-stack dev server (Express + WebSockets + Vite middleware on port 3000)
npm run dev

# 4. Typecheck and build production bundle
npm run lint
npm run build

# 5. Run production server
npm start
```

## Environment Variables

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PORT` | HTTP and WebSocket server port | `3000` |
| `SESSION_SECRET` | HMAC-SHA256 signing key for auth tokens | Ephemeral 32-byte random secret if unset |
| `DB_PATH` | SQLite database file path | `./data/tuneroom.db` |

## Push to Git

```bash
git remote add origin <YOUR_GIT_REPOSITORY_URL>
git push -u origin main
```

## Deploying to Vercel

This repository includes `vercel.json` configured for the Vite frontend (`npm run build` -> `dist` with SPA route rewrites):

```bash
# Using Vercel CLI
npm i -g vercel
vercel --prod
```

Or connect your Git repository directly in the Vercel Dashboard (`Framework Preset: Vite`, `Build Command: npm run build`, `Output Directory: dist`).

> **Note on Backend / WebSockets**: TuneRoom's backend (`server.ts`) uses persistent `ws` WebSockets and local SQLite (`node:sqlite`), which standard Vercel Serverless Functions do not host persistently. Deploying to Vercel builds and serves the static frontend (`dist`); for full-stack real-time sync, run `server.ts` (`npm start`) on a persistent Node.js host (such as Cloud Run, Railway, Render, or Fly.io) and route `/api/*` and WebSocket traffic to that backend.
