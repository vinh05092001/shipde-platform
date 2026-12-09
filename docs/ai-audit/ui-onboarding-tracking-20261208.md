# Onboarding and tracking · 8 December 2026

| Route | Finding | Change |
|---|---|---|
| /onboarding | P1. The carrier action opened an unrelated route. P2. Warnings and actions repeated across six cards. | Open carrier accounts directly. Group carrier, warehouse and first order into three rows. Show required profile setup, server progress and one expandable set of prerequisites. |
| /tracking | P2. Two headings and two paragraphs preceded the search. Invalid input left focus on the button. | Use one form, associate errors with the field and focus it on validation failure. Restore submitted waybill and carrier from the URL. |
| /tracking/[waybill] | P2. The current status appeared below the form and an order UUID. | Lead with status, freshness and update time. Highlight the newest event and keep older events available on demand. |
| /recipient-tracking/[token] | P2. Events had equal visual weight and loading used one line. | Emphasize current status and the newest event. Keep the masked code, link expiry, recovery and delivery requests accessible. |

## Decisions

- The API requires a shop profile. The first order requires server evidence of serviceability, quote and approved test creation. Its single CTA “Tạo đơn” opens `/orders/new` once carrier and warehouse are done and is disabled before that. The header refresh re-reads the evidence. No manual completion exists.
- Colours use brand tokens only (status, text, border and surface variables). Hardcoded slate, rose, emerald and amber classes were removed from the touched screens.
- The recipient page renders only the recipient projection. The masked waybill is shown exactly as the API returns it, and no other endpoint is called.
- The two waybill lookup routes use the existing signed-in shop scope. The token route remains public.
- These screens concern one shop setup or one shipment. The search remembers its carrier scope. The timeline shows the full available history.
- Both screenshot sets use the same synthetic API responses. The before set uses port 3200. The after set uses this checkout.

## Evidence

Desktop and mobile images are in `C:/Users/gumac/AI/shipde-ops/shots/1208-wave/onboarding-tracking/`.
Names follow `{before,after}-{onboarding,tracking,waybill,recipient}-{1440,390}.png`.
