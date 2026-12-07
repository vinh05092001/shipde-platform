export class PickupConfirmationError extends Error {}

export async function warehouseSaveError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  const fields = body?.error?.fields;
  if (
    response.status === 400 &&
    Array.isArray(fields) &&
    fields.some(
      (issue) =>
        (issue?.field === 'canonical_address' ||
          issue?.field === 'canonical_address.reference_version') &&
        ['CONFIRMATION_REQUIRED', 'REFERENCE_CHANGED', 'NOT_A_CANDIDATE'].includes(issue.code)
    )
  ) {
    return new PickupConfirmationError(
      'Kho chưa được lưu. Kiểm tra lại địa chỉ lấy hàng và xác nhận kết quả hiện tại.'
    );
  }
  return new Error(body?.error?.message || fallback);
}
