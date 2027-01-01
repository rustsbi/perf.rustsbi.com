// Inverse of .github/scripts/inline_report.py. Each field is a stream in tree order.
export function unpack([shapes, columns, root]) {
  const positions = new Map();

  function decode(value) {
    if (!Array.isArray(value)) return value;
    const shape = value[0];
    if (shape === -1) return value.slice(1).map(decode);
    return Object.fromEntries(shapes[shape].map(key => {
      const index = positions.get(key) ?? 0;
      positions.set(key, index + 1);
      return [key, decode(columns[key][index])];
    }));
  }

  return decode(root);
}
