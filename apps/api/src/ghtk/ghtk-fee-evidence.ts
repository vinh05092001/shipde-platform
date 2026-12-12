// Fail closed on credential echoes rather than mutating purportedly exact evidence.
export function feeExchange(
  request_body: string,
  response_body: string,
  serialized: string,
  received_at_ms: number,
  privateValues: readonly (string | undefined)[]
) {
  if (
    privateValues.some(
      (value) =>
        value &&
        (response_body.includes(value) ||
          serialized.includes(JSON.stringify(value).slice(1, -1)) ||
          request_body.includes(new URLSearchParams({ v: value }).toString().slice(2)))
    )
  )
    return undefined;
  return { request_body, response_body, received_at_ms };
}

const tokenRefusal =
  /^(?:invalid (?:api )?token|(?:api )?token (?:is invalid|not found|không hợp lệ|hết hạn))\.?$/iu;
export function isFeeTokenRefusal(value: unknown) {
  return typeof value === 'string' && tokenRefusal.test(value.trim());
}
