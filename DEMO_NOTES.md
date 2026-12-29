# ParkNet: what is real and what is simulated

## Simulated for the demo
| Feature | Today | In production |
|---|---|---|
| Payment | Mock order and approval when Razorpay keys are absent | Server verifies the Razorpay signature before confirming a booking |
| P2P booking | Confirmed in the browser only | Stored and verified on the server |
| Host KYC | New listings are marked unverified | Real document checks |
| Demo accounts | One-click sign in | Removed (VITE_DEMO_MODE=false) |
| Sample slots and figures | Shown when there is no server data | Live data only |

## Security in place
- Passwords are hashed; login attempts are rate limited.
- Signed, expiring login tokens; no self-service admin accounts.
- Booking checkout, rate changes and pricing-rule deletion are checked against ownership.
- Input is validated, unknown fields dropped, database operators rejected.
- Security headers, restricted CORS, request size limits.

- Live updates are sent only to signed-in users.
- A database lock stops two people booking the same slot at once.
- Host phone numbers are hidden from signed-out visitors.
- With Razorpay keys and DEMO_MODE off, a driver's booking needs a verified payment.

## Known next steps
- Test live payments end to end with Razorpay test keys.
- Create the payment order from the server's price, and refund if booking fails.
- Run `npm audit` and rotate any key that was ever committed.
