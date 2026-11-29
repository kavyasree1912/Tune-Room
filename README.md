# TuneRoom — Synchronized Listening Rooms

TuneRoom is a full-stack synchronized music listening room web application where friends join a virtual room and listen to the exact same beat at the exact same moment. Play, pause, seek, repeat, and skip stay synchronized across devices using a server-authoritative clock, drift correction, and automatic HTTP sync fallback.

## Features

- **Synchronized Playback Engine**: Server-authoritative playback state (`isPlaying`, `positionSec`, `updatedAtMs`, monotonic sequence number) with WebSocket `sync:ping` / `sync:pong` clock-offset calibration, smooth playback-rate drift correction (`±350ms` tolerance), and automatic HTTP sync fallback on serverless hosts.
- **Late Joiners & Reconnection Recovery**: Joining late, refreshing mid-song, or recovering from network drops jumps straight to the live beat.
- **Auth, Guest Join & Profile**: Secure account registration and login (`scrypt` salted password hashing + HMAC-SHA256 tokens), `HttpOnly` session restoration, instant Guest Join, and customizable member profiles.
- **Rooms Dashboard (`My Room`, `Public Room`, `Join by Code`)**: Create public or private rooms with custom studio backgrounds, unique codes (`TR-XXXX`), and shareable invite links (`/room/TR-XXXX`).
- **Music Explore & Multi-Language Search (`/music`)**: Search and preview tracks across Telugu, Hindi, Tamil, Malayalam, Kannada, English, and Instrumental catalogs, save favorite tracks, and queue songs directly into an active room.
- **Collaborative Queue & Repeat**: Add tracks from the Studio Library (streamed as stereo PCM WAV with HTTP `206` byte-range seeking), searched catalog tracks, or custom audio URLs; upvote, downvote, reorder, repeat, and remove tracks with automatic skip on load failures.
- **Host Controls & Automatic Handoff (`/settings`)**: Hosts can lock/unlock rooms, mute/unmute chat, toggle playback permissions (`Everyone` vs `Host Only`), change room backgrounds, transfer host ownership, remove members, or delete rooms.
- **Live Chat & Floating Reactions**: Real-time chat with system announcements, rate limiting, and animated floating emoji reactions (`🔥`, `❤️`, `🎧`, `✨`, `🙌`, `🎶`).

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite, Lucide Icons
- **Backend**: Node.js 22, Express 4, `ws` WebSockets, `node:sqlite` (SQLite in WAL mode)
- **Audio Streaming**: Server-synthesized stereo PCM WAV endpoints with HTTP `Range` support + iTunes catalog preview integration
- **Deployment**: Full-stack Node (`server.ts`) or Vercel (`vercel.json` + `api/index.ts`)

## Project Structure

```text
├── api/
│   └── index.ts                 # Vercel serverless API entrypoint
├── server/
│   ├── app.ts                   # Express REST API routes & rate limiting
│   ├── audio.ts                 # Stereo PCM WAV synthesizer & HTTP Range streaming
│   ├── auth.ts                  # scrypt password hashing, HMAC-SHA256 tokens & cookies
│   ├── db.ts                    # SQLite schema, migrations, queries & seed data
│   ├── music.ts                 # Multi-language music catalog search & aliases
│   ├── rateLimit.ts             # Sliding-window rate limiters
│   └── realtime.ts              # WebSocket room sync, chat, reactions & host handoff
├── src/
│   ├── components/              # TopNav, RoomDashboardSection, ArtworkImage
│   ├── context/                 # AuthContext session management
│   ├── lib/                     # API client & time/code formatting helpers
│   ├── pages/                   # Landing, Auth, Dashboard, MusicExplore, CreateRoom, Room, RoomSettings, Profile
│   └── shared/types.ts          # Shared TypeScript interfaces, presets & studio library
├── server.ts                    # Full-stack Node + WebSocket + Vite entrypoint
├── vercel.json                  # Vercel build, API rewrite & SPA routing config
└── package.json                 # Scripts & Node 22.x engine specification
```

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

## Key API Endpoints

| Method & Path | Description |
| :--- | :--- |
| `GET /api/health` | Server health & authoritative clock timestamp |
| `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/guest` | Authentication & guest sessions |
| `GET /api/auth/me`, `POST /api/auth/logout`, `PATCH /api/profile` | Session restoration & profile updates |
| `GET /api/rooms/public`, `GET /api/rooms/mine`, `POST /api/rooms` | Room discovery & creation |
| `GET /api/rooms/:code`, `PATCH /api/rooms/:code/settings`, `DELETE /api/rooms/:code` | Room state & host settings |
| `POST /api/rooms/:code/playback`, `POST /api/rooms/:code/chat` | HTTP playback sync & chat fallback |
| `POST /api/rooms/:code/queue`, `.../vote`, `.../reorder`, `DELETE .../queue/:trackId` | Collaborative queue operations |
| `GET /api/library`, `GET /api/audio/sample/:slug` | Studio tracks & byte-range WAV audio |
| `GET /api/music/search`, `GET/POST/DELETE /api/music/saved` | Multi-language catalog search & saved tracks |

## Demo Login Credentials

Seeded automatically on startup:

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
| `SESSION_SECRET` | HMAC-SHA256 signing key for auth tokens | Auto-generated secret stored locally if unset |
| `DB_PATH` | SQLite database file path | `./data/tuneroom.db` (or `/tmp/tuneroom.db` on Vercel) |

## Push to Git & Deploy on Vercel

1. **Push to GitHub**:
   ```bash
   git remote add origin <YOUR_GITHUB_REPO_URL>
   git push -u origin main
   ```
2. **Deploy to Vercel**:
   - Either run `npx vercel --prod` from your terminal, or import the GitHub repository in [Vercel](https://vercel.com/new) with:
     - **Framework Preset**: `Vite`
     - **Build Command**: `npm run build`
     - **Output Directory**: `dist`
     - **Node.js Version**: `22.x`
   - Once deployed, Vercel will generate and display your live `https://<your-project>.vercel.app` URL.
   - All `/api/*` endpoints run via `api/index.ts`, and Room playback/chat use automatic HTTP sync (`Live HTTP Sync`). Because Vercel serverless instances use ephemeral `/tmp` storage, deploy `server.ts` (`npm start`) on a persistent Node.js host (Railway, Render, Fly.io, or Cloud Run) if you need persistent WebSockets and durable SQLite storage across restarts.
