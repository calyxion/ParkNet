# ParkNet: handover for a coding agent

Smart parking hackathon app. `backend/` is Express + MongoDB (Mongoose) + Socket.IO. `frontend/` is React + Vite; most UI is in `frontend/src/App.jsx`, data calls in `src/api.js`.

## Status: read first
Recent security, bug and UI changes passed syntax checks only. **Nothing has been installed, built, run or tested against a database.** Start by doing that.

## Run
1. MongoDB running (local or Atlas).
2. `cd backend && npm install`, copy `.env.example` to `.env`, then `npm run dev`.
3. `cd frontend && npm install`, copy `.env.example` to `.env`, then `npm run dev` (http://localhost:5173).

Never overwrite an existing `.env`; add missing keys to it.

## Environment
- Backend: `MONGO_URI`, `JWT_SECRET` (32+ chars in production), `JWT_EXPIRES_IN=1d`, `FRONTEND_URL`, `NODE_ENV`, `PORT`, `DEMO_MODE=true`.
- Optional: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `NVIDIA_API_KEY`, `NVIDIA_MODEL`, `NVIDIA_BASE_URL`.
- Frontend: `VITE_BACKEND_URL`, `VITE_DEMO_MODE`, `VITE_RAZORPAY_KEY_ID`.
- For the demo, `DEMO_MODE=true` is required if any Razorpay value (even a placeholder) is set.

## Rules
- Keep the simulated features (see `DEMO_NOTES.md`) unless the owner asks to change them.
- Keep the design: mostly white, parking yellow `#ffd21f`, little black, rounded controls, system font, top-down map with cars. Static pages, no 3D. Theme tokens are `T` in `App.jsx` and `ChatWidget.jsx`; shared CSS is at the end of `src/index.css`.
- Keep access checks, validation schemas and `DEMO_MODE` gating. A new request field must be added to its Zod schema or it is dropped.

## Changed
- Auth: no admin signup, 8+ character passwords, HS256, suspended users blocked, limiter on login/register only.
- Access: ownership checks on checkout, rates, pricing rules; booking lists scoped by role; private slot fields hidden.
- Input: unknown fields stripped, `$` and dotted keys rejected, size limits.
- Payments: proof checked for drivers in live mode.
- Sockets need a token; `SlotLock` collection prevents double booking.
- Bugs: overnight pricing, slot hold, data loading before login, logout on refresh, socket reconnect, request retries.
- UI: new theme on all screens, new login and parking map.

## Test checklist
- [ ] `npm run build` in frontend; no console errors on any page.
- [ ] Sign in as each demo account; refresh keeps the session.
- [ ] Driver: book, see the QR, check out.
- [ ] Operator: sees bookings, scans a QR.
- [ ] Two browsers: map updates live; same slot cannot be booked twice.
- [ ] P2P listing, waitlist, chat, demo payment.
- [ ] Text is readable on every screen, including phone width.

There is no seed script in the repo: demo accounts and facilities must already exist in the database. Public signup cannot create an admin, so set that role in the database. An operator only sees facilities whose `ownerId` is that account.

## Open issues, in priority order
1. Live payments untested; the order uses a client estimate, not the server price, and there is no refund if booking fails.
2. Client hardcodes a placeholder `parkingId` and `DEFAULT_PARKING_ID`; only one facility really works.
3. P2P booking and part of the QR gate fallback run only in the browser.
4. Made-up sample slots show when slot data is missing; booking them fails.
5. Demo passwords ship in the frontend; the login token is in localStorage.
6. `firebase.js` appears unused and holds a project key: confirm, remove, check Firebase rules.
7. Dynamic pricing always receives 0 occupancy.
8. Run `npm audit`; add automated tests.
