import {createContext, type RefObject} from 'react';

/** Modal-owned popovers stay inside the enclosing dialog's focus and accessibility scope. */
export const DialogPopoverRoot = createContext<RefObject<HTMLElement | null> | null>(null);
