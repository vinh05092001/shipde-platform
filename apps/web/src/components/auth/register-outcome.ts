/**
 * Registration replies are identical for new and existing identifiers (leak-scrape P1-2): the
 * screen moves to "check your inbox" for the contact the user submitted, and never depends on
 * account ids the API no longer returns.
 */
export function pendingVerificationContact(
  data: { email?: string; phone?: string } | undefined,
  submitted: { email: string; phone: string }
): { email: string; phone: string } {
  return { email: data?.email || submitted.email, phone: data?.phone || submitted.phone };
}
