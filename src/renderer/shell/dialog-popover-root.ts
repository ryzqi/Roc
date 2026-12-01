import {createContext, type RefObject} from 'react';

/** Modal-owned popovers stay inside Radix's focus scope and accessibility tree. */
export const DialogPopoverRoot = createContext<RefObject<HTMLElement | null> | null>(null);
