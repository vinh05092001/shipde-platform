# FEAT-QTE-MAP-F — Warehouse pins and ward reference points

- Parent: FEAT-QTE-MAP (carrier comparison map)
- Scope: coordinate storage and entry only. No map SDK, automatic geocoding, quote routing change, or public pin endpoint.

## Acceptance criteria

- **AC-QTE-MAP-F-01:** Existing and new warehouses start unpinned. A warehouse editor can set or clear the pin in the existing edit form. No request is sent to Google; the map link opens only when clicked. Display “Chưa ghim” when unpinned.
- **AC-QTE-MAP-F-02:** The existing warehouse PATCH and its warehouse scope/tenant checks apply. Omit both fields to keep the pin; submit two numbers to pin or two nulls to clear. A missing half, mixed pair, nonnumeric value or out-of-range coordinate is rejected with Vietnamese feedback and no write. The Vietnam bounding box is inclusive (lat 8–24, lon 102–118); it is not a national boundary polygon.
- **AC-QTE-MAP-F-03:** Pins are stored to six decimal places, with server-owned source and timestamp, and audited in the existing warehouse update transaction. Clearing nulls all four fields. A manually placed pin is independent of address text; the editor must adjust or clear it when the warehouse moves. GET and list keep existing scope rules.
- **AC-QTE-MAP-F-04:** An operator can import the local Open Admin Data ward file (CC BY 4.0). Only valid coordinates matching a ward code in the explicitly named active address reference are upserted, with leading zeros intact. Report unmatched input codes, invalid/missing input coordinates, and official ward codes without a usable input point. Replaying an identical import changes zero rows. Missing points do not delete an existing record; downstream map work must use points from the selected import version and never invent a centroid or treat one as a warehouse pin.
- **AC-QTE-MAP-F-05:** Downstream presentation can import the attribution constant: “Toạ độ phường/xã: © Open Admin Data, CC BY 4.0”. No dataset snapshot is committed.

## Operator procedure

After applying the additive migration and activating the intended FEAT-ADR-01 reference, download [the provider’s ward JSON](https://github.com/open-admin-data/vietnam-administrative-divisions/blob/main/data/all-ward.json) at a pinned revision. Keep the original download and its license outside the repository. Record the upstream revision and file SHA-256 in the operator receipt. With the intended database explicitly configured:

```sh
bun tools/ward-reference/import.ts /path/to/all-ward.json <upstream-revision> <active-reference-label>
```

Inspect the matched, changed and missing-code lists before using the data. The script does not download data, seed warehouses, or activate an address release.
