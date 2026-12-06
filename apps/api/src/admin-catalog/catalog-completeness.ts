import type { Prisma } from '@prisma/client';

/** A2 can edit values only. Compare identities of the complete copy and verify live-read links. */
export async function isCompleteDraft(
  tx: Prisma.TransactionClient,
  revision: string,
  source: string
) {
  const [result] = await tx.$queryRaw<Array<{ complete: boolean }>>`
    WITH identities AS (
      SELECT catalog_revision, 'carrier' AS kind, ARRAY[code::text] AS key
      FROM carriers WHERE catalog_revision IN (${revision}, ${source})
      UNION ALL
      SELECT catalog_revision, 'service', ARRAY[carrier_code::text, code]
      FROM carrier_services WHERE catalog_revision IN (${revision}, ${source})
      UNION ALL
      SELECT catalog_revision, 'status', ARRAY[code::text]
      FROM canonical_status_references WHERE catalog_revision IN (${revision}, ${source})
      UNION ALL
      SELECT catalog_revision, 'fee', ARRAY[code::text]
      FROM fee_component_references WHERE catalog_revision IN (${revision}, ${source})
      UNION ALL
      SELECT catalog_revision, 'mapping', ARRAY[carrier_code::text, domain, raw_key]
      FROM catalog_compatibility_mappings WHERE catalog_revision IN (${revision}, ${source})
    )
    SELECT
      (SELECT count(DISTINCT kind) = 5 FROM identities WHERE catalog_revision = ${source})
      AND NOT EXISTS (
        SELECT 1 FROM identities GROUP BY kind, key
        HAVING count(*) FILTER (WHERE catalog_revision = ${source}) <> 1
            OR count(*) FILTER (WHERE catalog_revision = ${revision}) <> 1
      )
      AND NOT EXISTS (
        SELECT 1 FROM carrier_services s
        LEFT JOIN carriers c ON c.id = s.carrier_id AND c.catalog_revision = ${revision}
          AND c.code = s.carrier_code
        WHERE s.catalog_revision = ${revision} AND c.id IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM catalog_compatibility_mappings m
        WHERE m.catalog_revision = ${revision} AND (
          m.domain NOT IN ('STATUS', 'FEE', 'CARRIER_ALIAS')
          OR (m.carrier_code IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM carriers c WHERE c.catalog_revision = ${revision} AND c.code = m.carrier_code
          ))
          OR NOT CASE m.disposition
            WHEN 'UNMAPPED' THEN m.canonical_code IS NULL
            WHEN 'MAPPED' THEN CASE m.domain
              WHEN 'STATUS' THEN EXISTS (SELECT 1 FROM canonical_status_references s
                WHERE s.catalog_revision = ${revision} AND s.code = m.canonical_code)
              WHEN 'FEE' THEN EXISTS (SELECT 1 FROM fee_component_references f
                WHERE f.catalog_revision = ${revision} AND f.code = m.canonical_code)
              WHEN 'CARRIER_ALIAS' THEN EXISTS (SELECT 1 FROM carriers c
                WHERE c.catalog_revision = ${revision} AND c.code::text = m.canonical_code)
              ELSE false END
            ELSE false END
        )
      ) AS complete`;
  return result?.complete === true;
}
