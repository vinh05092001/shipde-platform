const MAX_EVENT_CHARS = 64 * 1024;
const HANDSHAKE_FAILURE =
  /runner handshake task failed|CreateProcess Rejected.*Failed to create unified exec process/i;

export const SANDBOX_LOOP = 'CIRCUIT_BREAKER_SANDBOX_LOOP';

/** Recognize two distinct Codex command failures. Keep model text out of the receipt. */
export function createSandboxBreaker() {
  let remainder = '';
  let droppingOversizeEvent = false;
  const failures = new Set();

  return (chunk) => {
    const lines = String(chunk).split('\n');
    const tail = lines.pop();
    for (const line of lines) {
      const event = droppingOversizeEvent ? '' : remainder + line;
      remainder = '';
      droppingOversizeEvent = false;
      if (event.length > MAX_EVENT_CHARS || !HANDSHAKE_FAILURE.test(event)) continue;

      let message;
      try {
        message = JSON.parse(event);
      } catch {
        continue;
      }
      const item = message?.item;
      if (
        message?.type === 'item.completed' &&
        item?.type === 'command_execution' &&
        item.status === 'failed' &&
        typeof item.id === 'string' &&
        typeof item.aggregated_output === 'string' &&
        HANDSHAKE_FAILURE.test(item.aggregated_output)
      ) {
        failures.add(item.id);
        if (failures.size === 2) return true;
      }
    }
    if (remainder.length + tail.length > MAX_EVENT_CHARS) {
      remainder = '';
      droppingOversizeEvent = true;
    }
    if (!droppingOversizeEvent) remainder += tail;
    return false;
  };
}
