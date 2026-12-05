/** FEAT-BNK-01 D3: the only automatic match kind; suggestions (FEAT-BNK-02) are a separate kind. */
export const EXACT_REFERENCE = 'EXACT_REFERENCE' as const;

export type MatchOutcome = 'MATCHED' | 'ALREADY_MATCHED' | 'UNLINKED' | 'AMBIGUOUS' | 'NO_MATCH';

/** An eligible bank line: non-error, not a duplicate, CREDIT, with a transfer reference (D2). */
export interface BankCandidate {
  line_id: string;
  row_number: number;
  transaction_id: string;
  transfer_reference: string;
}

/** One carrier settlement batch, identified by (carrier account, batch reference), D4. */
export interface BatchHit {
  carrier_account_id: string;
  batch_ref: string;
  /** The latest STAGED carrier statement import that carries this batch (lineage). */
  carrier_statement_import_id: string;
}

export interface LineDecision {
  candidate: BankCandidate;
  outcome: MatchOutcome;
  /** Set for MATCHED (the new link); never for the other outcomes. */
  batch: BatchHit | null;
}

/**
 * Pure decision (D3-D6). A reference matches a batch only when it is equal, character for
 * character, to the batch reference: no trimming, case folding or substring search. A line auto-
 * matches only when exactly one batch in the whole shop carries its reference and that batch's
 * account is inside the actor's scope; two or more batches are AMBIGUOUS (left for review); none,
 * or one outside the actor's scope, is NO_MATCH. A transaction already linked stays as it is; one a
 * person unlinked (A2, D15) is UNLINKED and never linked again.
 */
export function decideExactMatches(
  candidates: BankCandidate[],
  hits: BatchHit[],
  accountsInScope: ReadonlySet<string>,
  alreadyMatched: ReadonlySet<string>,
  unlinked: ReadonlySet<string> = new Set()
): LineDecision[] {
  const byRef = new Map<string, BatchHit[]>();
  for (const hit of hits) {
    const list = byRef.get(hit.batch_ref) ?? [];
    if (!list.some((h) => h.carrier_account_id === hit.carrier_account_id)) list.push(hit);
    byRef.set(hit.batch_ref, list);
  }
  return candidates.map((candidate): LineDecision => {
    if (alreadyMatched.has(candidate.transaction_id)) {
      return { candidate, outcome: 'ALREADY_MATCHED', batch: null };
    }
    if (unlinked.has(candidate.transaction_id)) {
      return { candidate, outcome: 'UNLINKED', batch: null };
    }
    const found = byRef.get(candidate.transfer_reference) ?? [];
    if (found.length > 1) return { candidate, outcome: 'AMBIGUOUS', batch: null };
    const [only] = found;
    if (!only || !accountsInScope.has(only.carrier_account_id)) {
      return { candidate, outcome: 'NO_MATCH', batch: null };
    }
    return { candidate, outcome: 'MATCHED', batch: only };
  });
}

export function countOutcomes(decisions: LineDecision[]) {
  const count = (o: MatchOutcome) => decisions.filter((d) => d.outcome === o).length;
  return {
    eligible_count: decisions.length,
    matched_count: count('MATCHED'),
    already_matched_count: count('ALREADY_MATCHED'),
    unlinked_count: count('UNLINKED'),
    ambiguous_count: count('AMBIGUOUS'),
    no_match_count: count('NO_MATCH'),
  };
}
