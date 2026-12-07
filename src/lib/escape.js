// Escape closes one thing at a time: the most recently opened dialog, editor
// or pop-up. Each registers its close action while it is open; one keydown
// listener calls only the top one. Inputs that handle Escape themselves (and
// stop it) still come first.
import { useEffect, useRef } from 'react';

/** A stack of close actions. `add` returns a function that removes the entry. */
export function createEscapeStack() {
  const stack = [];
  return {
    add(entry) {
      stack.push(entry);
      return () => {
        const i = stack.lastIndexOf(entry);
        if (i >= 0) stack.splice(i, 1);
      };
    },
    /** Closes the top entry; true when something was closed. */
    handle(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || !stack.length) return false;
      event.preventDefault();
      stack[stack.length - 1].current();
      return true;
    },
    get size() {
      return stack.length;
    },
  };
}

const shared = createEscapeStack();
let listening = false;

/** Closes with Escape while `active`, unless something opened after it is still open. */
export function useEscape(onEscape, active = true) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return undefined;
    if (!listening && typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => shared.handle(e));
      listening = true;
    }
    return shared.add(ref);
  }, [active]);
}
