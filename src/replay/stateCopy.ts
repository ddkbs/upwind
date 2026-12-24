/**
 * Allocation-free helpers for plain-data trees (numbers, booleans, strings,
 * nulls, arrays, nested plain objects), which is what SimulationState is.
 */

type Tree = Record<string, unknown>;

const isObj = (v: unknown): v is Tree => typeof v === 'object' && v !== null;

/** Deep clone of a plain-data tree. */
export function cloneTree<T>(src: T): T {
  if (Array.isArray(src)) return src.map((v) => cloneTree(v)) as unknown as T;
  if (isObj(src)) {
    const out: Tree = {};
    for (const k of Object.keys(src)) out[k] = cloneTree(src[k]);
    return out as T;
  }
  return src;
}

/**
 * Copy `src` into the already shaped `dst`, reusing its objects and arrays.
 * Allocates only where the shape differs (e.g. a field that was null).
 */
export function copyInto(dst: Tree, src: Tree): void {
  for (const k in src) {
    const v = src[k];
    const d = dst[k];
    if (Array.isArray(v)) {
      if (Array.isArray(d) && d.length === v.length) {
        for (let i = 0; i < v.length; i++) {
          const e = v[i];
          if (isObj(e) && isObj(d[i]) && !Array.isArray(e)) copyInto(d[i] as Tree, e);
          else d[i] = cloneTree(e);
        }
      } else dst[k] = cloneTree(v);
    } else if (isObj(v)) {
      if (isObj(d) && !Array.isArray(d)) copyInto(d, v);
      else dst[k] = cloneTree(v);
    } else dst[k] = v;
  }
}

/**
 * Interpolate two trees of the same shape into `out`. Numbers are lerped
 * (angles that jump by more than half a turn take the nearest frame instead of
 * spinning the long way round), everything else is taken from the nearer frame.
 */
export function lerpInto(out: Tree, a: Tree, b: Tree, t: number): void {
  for (const k in a) {
    const av = a[k];
    const bv = b[k];
    if (typeof av === 'number' && typeof bv === 'number') {
      const diff = bv - av;
      out[k] = k.endsWith('Rad') && Math.abs(diff) > Math.PI ? (t < 0.5 ? av : bv) : av + diff * t;
    } else if (Array.isArray(av) && Array.isArray(bv) && av.length === bv.length) {
      let arr = out[k];
      if (!Array.isArray(arr) || arr.length !== av.length) {
        arr = cloneTree(av);
        out[k] = arr;
      }
      const o = arr as unknown[];
      for (let i = 0; i < av.length; i++) {
        const ae = av[i];
        const be = bv[i];
        if (typeof ae === 'number' && typeof be === 'number') o[i] = ae + (be - ae) * t;
        else if (isObj(ae) && isObj(be) && isObj(o[i])) lerpInto(o[i] as Tree, ae, be, t);
        else o[i] = cloneTree(t < 0.5 ? ae : be);
      }
    } else if (isObj(av) && isObj(bv) && !Array.isArray(av) && !Array.isArray(bv)) {
      if (!isObj(out[k])) out[k] = cloneTree(av);
      lerpInto(out[k] as Tree, av, bv, t);
    } else {
      out[k] = cloneTree(t < 0.5 ? av : bv);
    }
  }
}
