# ParkNet

Real-time smart parking reservation and management web application built with React 19, Vite 8, Express 5, MongoDB (Mongoose), and Socket.IO.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Live Demo:** https://park-spot-nine.vercel.app

## Overview

ParkNet manages multi-level parking facilities without requiring physical IoT barrier or sensor hardware. Drivers browse live floor availability, hold and book spots, pay via demo mode or Razorpay, and receive QR gate passes. Operators and administrators monitor occupancy, verify QR passes, adjust hourly rates, and review live revenue reports.

## Implemented Features

- **Multi-Level Live Parking Map** across 6 floors (`B2`, `B1`, `GF`, `L1`, `L2`, `L3`) with rate-ordered rows (Premium, EV, Standard, Accessible) and distinct top-down SVG silhouettes for **Car**, **Bike**, **SUV**, **Truck**, and **EV Car**.
- **EV Charging Slot Rule:** EV slots accept **EV Car** bookings only (enforced in both the UI and `POST /api/v1/bookings`).
- **Concurrency-Safe Holds & Bookings:** 60-second temporary `SlotHold` locks plus a `SlotLock` collection to prevent double bookings during concurrent requests.
- **Role-Based Access & Data Privacy:**
  - `ADMIN` (`admin`): full access across facilities, rates, reports, P2P market, and all bookings.
  - `OWNER` (`operator`): bookings, QR verification, rates, and slot PII scoped strictly to facilities matching their `ownerId`.
  - `COMMUTER` (`user`): sees own bookings, P2P market, waitlist, and profile; other drivers' slot plates and owner names are stripped server-side.
  - P2P `hostPhone` is visible only to `ADMIN` and the listing's own `hostId`.
- **QR Gate Passes:** Tokenized QR generation on booking (`qrcode.react` / `qrcode`) and server verification via `POST /api/v1/qr/verify`.
- **Real-Time Sync:** Authenticated Socket.IO rooms (`DEFAULT_PARKING_ID` and facility `parkingId`) broadcast `slot_updated`, `slot:held`, `slot:released`, `booking_updated`, `booking:cancelled`, `rates:updated`, and `p2p:updated`.
- **Global Search (`Ctrl+K`):** Searches pages, actions, live slots, bookings (`BKG...`), vehicles, and P2P spots with scroll-and-highlight navigation.
- **Aadhaar-Style Plate Input:** Auto-spaces and validates Indian vehicle plates (`TN 25 AT 8223`) as you type.
- **P2P Parking Marketplace:** Browse, filter, view details, create listings, and submit reviews backed by MongoDB (note: P2P *booking* confirmation currently runs client-side; see [Limitations](#limitations)).
- **Customer Support Chat:** Live AI assistant via `POST /api/v1/chat/message` using NVIDIA NIM (`nvidia/nemotron-3.5-lightning-30b-a3b`) grounded with a live snapshot of `ParkingSlot` and `P2PListing` documents.
- **Reports & Health:** Live 7-day / 30-day revenue charts, real booking-derived payment method breakdown and average stay duration, plus a live `GET /api/health` database monitor in Settings.
- **Theme & UI:** Light mode default (white + parking yellow `#ffd21f`) with a compact **Dark Mode** toggle persisted in `localStorage`, Phosphor SVG icons, `Inter` + `Space Mono` typography, reduced-motion-safe liquid transitions, and profile password change (`PUT /api/v1/auth/password`).

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, Vite 8, Socket.IO Client 4.8, `qrcode.react`, ESLint 9 |
| **Backend** | Node.js, Express 5, MongoDB (Mongoose 9), Socket.IO 4.8, Zod 4, JWT (`HS256`), `bcrypt`, Helmet, CORS, `express-rate-limit`, `node-cron`, `qrcode` |
| **Integrations** | Razorpay (optional; mock mode when `DEMO_MODE=true` or keys omitted), NVIDIA NIM via `openai` SDK (optional) |

## Prerequisites

- **Node.js** 20+ (matches `.github/workflows/release.yml`)
- **npm**
- **MongoDB** (local instance or MongoDB Atlas)

## Installation

```bash
git clone https://github.com/calyxion/ParkNet.git
cd ParkNet

cd backend
npm install
cp .env.example .env

cd ../frontend
npm install
cp .env.example .env
```

## Configuration

### Backend (`backend/.env`)
| Variable | Purpose | Default / Example |
| :--- | :--- | :--- |
| `PORT` | HTTP & Socket.IO server port | `5000` |
| `NODE_ENV` | Runtime mode | `development` |
| `DEMO_MODE` | Keeps simulated payments working even if placeholder Razorpay keys are set | `true` |
| `MONGO_URI` | MongoDB connection string | `mongodb://127.0.0.1:27017/parkslot` |
| `JWT_SECRET` | Signing secret (use 32+ chars in production) | — |
| `JWT_EXPIRES_IN` | Token lifetime | `1d` |
| `FRONTEND_URL` | Allowed CORS & Socket.IO origin | `http://localhost:5173` |
| `NVIDIA_API_KEY` | Optional key for Customer Support AI chat | — |
| `NVIDIA_MODEL` | NVIDIA NIM model ID | `nvidia/nemotron-3.5-lightning-30b-a3b` |
| `NVIDIA_BASE_URL` | OpenAI-compatible endpoint | `https://integrate.api.nvidia.com/v1` |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Optional live Razorpay credentials | — |

### Frontend (`frontend/.env`)
| Variable | Purpose | Example |
| :--- | :--- | :--- |
| `VITE_BACKEND_URL` | Backend origin (leave empty for same-origin proxy) | `http://localhost:5000` |
| `VITE_DEMO_MODE` | Shows one-click demo sign-in buttons (`false` to hide) | `true` |
| `VITE_RAZORPAY_KEY_ID` | Public Razorpay key id (live payments only) | — |

## Usage

Run both servers in separate terminals:

```bash
# Terminal 1 — Backend (http://localhost:5000)
cd backend
npm run dev

# Terminal 2 — Frontend (http://localhost:5173)
cd frontend
npm run dev
```

For production builds:

```bash
# Backend
cd backend && npm start

# Frontend
cd frontend && npm run build && npm run preview
```

## API Overview

| Base Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Live server & MongoDB connection status |
| `/api/v1/auth` | Register, login, `GET /me`, `PUT /password` |
| `/api/v1/parking` | Facilities and slot listings (privacy-filtered by role & facility ownership) |
| `/api/v1/slots` | `GET`/`PUT /rates`, `POST /:slotId/hold`, `POST /:slotId/release` |
| `/api/v1/bookings` | Availability, list (scoped by role), create (EV rule + lock), cancel, complete |
| `/api/v1/qr` | `POST /verify` gate pass validation (`OWNER` / `ADMIN`) |
| `/api/v1/pricing` | Dynamic pricing rules CRUD |
| `/api/v1/waitlist` | Join, check position, leave waitlist |
| `/api/v1/p2p` | List (`hostPhone` restricted to host/`ADMIN`), create listing, add review |
| `/api/v1/payments` | Create Razorpay / mock payment order and verify signature |
| `/api/v1/chat` | `POST /message` live-data-grounded Customer Support AI |

See [docs/API.md](./docs/API.md) and [docs/Architecture.md](./docs/Architecture.md) for additional background documentation.

## Project Structure

```text
ParkNet/
├── .github/workflows/release.yml   # Tag-triggered frontend release build
├── backend/
│   ├── server.js                   # Entry point (HTTP server, Socket.IO, DB, cron)
│   ├── .env.example
│   └── src/
│       ├── app.js                  # Express middleware, rate limits, routes, /api/health
│       ├── config/db.js            # Mongoose connection
│       ├── controllers/            # Auth, booking, chat, p2p, parking, payment, pricing, qr, slot, waitlist
│       ├── jobs/cron.js            # Scheduled cleanup tasks
│       ├── middleware/             # JWT auth & Zod validation
│       ├── models/                 # Booking, ChatSession, P2PListing, Parking, ParkingSlot, PricingRule, SlotHold, SlotLock, User, Waitlist
│       ├── routes/                 # Express route definitions
│       ├── services/               # Availability, pricing, and unused ai/ helper module
│       └── sockets/index.js        # Authenticated Socket.IO room management
├── frontend/
│   ├── index.html
│   ├── public/favicon.svg          # Vector SVG favicon
│   ├── .env.example
│   └── src/
│       ├── main.jsx                # React root entry point
│       ├── App.jsx                 # Main SPA views, modals, state, theme toggle
│       ├── ChatWidget.jsx          # Customer Support floating chat widget
│       ├── Icons.jsx               # Inline Phosphor SVG icons
│       ├── api.js                  # REST + Socket.IO client & helpers
│       ├── index.css               # Light/Dark themes & liquid motion CSS
│       ├── styles/globals.css      # Legacy/reusable design styles
│       └── design/                 # Legacy/reusable component library
├── docs/                           # Reference documentation
├── AGENTS.md                       # Agent handover notes
├── CLAUDE.md                       # Repository notes
├── DEMO_NOTES.md                   # Real vs. simulated features
├── LICENSE                         # MIT License
└── README.md
```

## Testing & Verification

- No automated unit/integration test suite is configured in `package.json` yet.
- Frontend lint: `cd frontend && npm run lint`
- Frontend build: `cd frontend && npm run build`
- Backend syntax check: `node --check backend/server.js` (and files under `backend/src/`)

## Releases

Tagged builds (`v*`) package `frontend/dist` and publish SHA-256 checksums via `.github/workflows/release.yml`. View published releases at [github.com/calyxion/ParkNet/releases](https://github.com/calyxion/ParkNet/releases).

## Limitations

- **Simulated demo features:** See [DEMO_NOTES.md](./DEMO_NOTES.md). Mock payments run when `DEMO_MODE=true` or Razorpay keys are absent; P2P *booking* confirmation runs client-side only; new P2P listings are marked unverified.
- **No seed script in repo:** Demo users and parking facilities must already exist in MongoDB.
- **Payments hardening pending:** Live Razorpay checkout uses a client-estimated order amount and does not automatically refund if booking creation fails afterward.
- **Dependency audit:** `npm audit --omit=dev` currently reports known advisories in transitive dependencies (see audit output before production deployment).
- **Single-facility default:** The client falls back to `DEFAULT_PARKING_ID` when selecting the active facility.
- **Legacy folders:** `frontend/src/design/`, `frontend/src/styles/globals.css`, and `backend/src/services/ai/` remain in the repo for reference but are not wired into the active app.

## Contributing

1. Fork the repository and create a feature branch.
2. Keep changes minimal, run `cd frontend && npm run build` and `npm run lint`, and check modified backend files with `node --check`.
3. Never commit `.env` files, keys, or database dumps.
4. Open a pull request describing what changed and how you verified it.

## License

MIT — see [LICENSE](./LICENSE).
