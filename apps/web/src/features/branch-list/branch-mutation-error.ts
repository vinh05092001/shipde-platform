export class BranchCodeConflictError extends Error {
  constructor() {
    super('Mã chi nhánh đã được sử dụng. Hãy chọn mã khác.');
  }
}

export async function requireBranchWrite(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  if (response.status === 409) {
    const body = await response.json().catch(() => null);
    if (body?.error?.code === 'BRANCH_CODE_EXISTS') throw new BranchCodeConflictError();
  }
  throw new Error(fallback);
}
