// One matt, painted-metal surface for every part, as in Rack Studio: shinier values made the racks look like mirrors.
export function finish(layer) {
  return /^conn/.test(layer) ? { metalness: 0.02, roughness: 0.65 } : { metalness: 0.16, roughness: 0.64 };
}

// Unit templates are centred at the origin. Measurements are millimetres.
export function placement(p, depth) {
  const z = p.z1 ?? 0, back = p.z0 ?? z - depth;
  return [(p.x0 + p.x1) / 2000, (p.y0 + p.y1) / 2000, (back + z) / 2000,
    (p.x1 - p.x0) / 1000, (p.y1 - p.y0) / 1000, (z - back) / 1000];
}
