# PAYMENT_WEBHOOKS Fix Plan

## Changes

None (N/A — no payment/webhook integration).

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] `grep` for Stripe/payment webhook handlers across the repo returns none
- [x] No payment provider keys or endpoints exist in the app

## Manual verification (for the human)

- If a payment integration is introduced, add signature verification, event-ID idempotency storage,
  and lifecycle event handlers before launch.
