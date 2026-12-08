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

/** The API accepts one identifier per registration (security review P1-b); say so before sending. */
export function identifierChoiceError(email: string, phone: string): string | null {
  return email.trim() && phone.trim()
    ? 'Chỉ nhập email hoặc số điện thoại, không nhập cả hai'
    : null;
}
