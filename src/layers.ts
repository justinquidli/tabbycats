import { useEffect, useMemo, useState } from 'react';

// Pop-up windows that can open from each other (a thread from a profile, a profile from a thread)
// stack in the order they opened: the newest is on top, and Escape closes it first.
const open: number[] = [];
let next = 0;

export function useLayer() {
  const [id] = useState(() => ++next);
  const [z] = useState(() => 10 + open.length);
  useEffect(() => {
    open.push(id);
    return () => {
      const i = open.indexOf(id);
      if (i >= 0) open.splice(i, 1);
    };
  }, [id]);
  return useMemo(() => ({ z, isTop: () => open[open.length - 1] === id }), [id, z]);
}
