'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import type { SupportField } from './support-command';

type Draft = Record<SupportField, string>;
const EMPTY: Draft = { subject: '', description: '' };

// In memory only, never in browser storage. The shell remounts the page when the session ends,
// so the typed text lives here while a form holds it and is forgotten once none does
// (the ticket was created or the user left the page).
let draft = EMPTY;
let holders = 0;

export function useSupportDraft() {
  const [values, setValues] = useState<Draft>(() => draft);

  useLayoutEffect(() => {
    holders += 1;
    return () => {
      holders -= 1;
      // A remount releases and takes the draft in one commit; only a real leave finds no holder.
      setTimeout(() => {
        if (holders === 0) draft = EMPTY;
      }, 0);
    };
  }, []);

  useEffect(() => {
    draft = values;
  }, [values]);

  return [values, setValues] as const;
}
