# Carrier Catalog visual check

Use the Linux Playwright image matching the lockfile version (`mcr.microsoft.com/playwright:v1.64.1-noble`).
Build the real Next app with `pnpm --filter @shipde/web build`. Point that build at a disposable, seeded
Carrier Catalog API. Supply `SHIPDE_VISUAL_STORAGE_STATE` with a path outside the checkout to the
test shop session with `iam:carrier_catalog:read`; run the login fixture against
`http://127.0.0.1:3110` so the session matches the visual test origin.

From `apps/web`, run `pnpm exec playwright test -c playwright.visual.config.ts`.
For initial capture or an intentional design change, run the same command with
`--update-snapshots=all` in the same image and review the resulting image diff before committing it.
Do not commit the session state or upload it with the screenshot artifacts.

This test is opt-in until a Linux baseline and fixture provisioning are verified.
