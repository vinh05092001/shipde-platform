export function scanPolyglotMalware(buffer: Buffer): { isSuspicious: boolean; reason?: string } {
  const contentStr = buffer.toString('latin1').toLowerCase();

  const DANGEROUS_PATTERNS = [
    { pattern: '<?php', reason: 'Embedded PHP script tag detected.' },
    { pattern: '<script', reason: 'Embedded HTML script tag detected.' },
    { pattern: 'javascript:', reason: 'Embedded JavaScript protocol detected.' },
    { pattern: '<iframe', reason: 'Embedded iframe element detected.' },
    { pattern: '/bin/sh', reason: 'Embedded shell interpreter command detected.' },
    { pattern: '/bin/bash', reason: 'Embedded bash interpreter command detected.' },
    { pattern: 'powershell.exe', reason: 'Embedded PowerShell command detected.' },
  ];

  for (const item of DANGEROUS_PATTERNS) {
    if (contentStr.includes(item.pattern)) {
      return { isSuspicious: true, reason: item.reason };
    }
  }

  // Check for true embedded PE header (MZ with valid PE pointer) across the full buffer
  let mzIdx = buffer.indexOf(Buffer.from([0x4d, 0x5a]), 1);
  while (mzIdx !== -1 && mzIdx <= buffer.length - 64) {
    const peOffset = buffer.readUInt32LE(mzIdx + 0x3c);
    if (
      peOffset > 0 &&
      peOffset < 1024 &&
      mzIdx + peOffset + 4 <= buffer.length &&
      buffer[mzIdx + peOffset] === 0x50 &&
      buffer[mzIdx + peOffset + 1] === 0x45 &&
      buffer[mzIdx + peOffset + 2] === 0x00 &&
      buffer[mzIdx + peOffset + 3] === 0x00
    ) {
      return {
        isSuspicious: true,
        reason: 'Embedded DOS/PE executable binary detected inside file.',
      };
    }
    mzIdx = buffer.indexOf(Buffer.from([0x4d, 0x5a]), mzIdx + 1);
  }

  return { isSuspicious: false };
}

export function hasPngSignature(buffer: Buffer) {
  return buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
}
