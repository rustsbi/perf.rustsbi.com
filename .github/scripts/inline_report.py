"""Compact dashboard data for embedding in HTML. See dist/inline-report.js."""


def pack(report):
    """Store each object's key order once and group values by field for gzip."""
    shapes = {}
    columns = {}

    def encode(value):
        if isinstance(value, dict):
            shape = shapes.setdefault(tuple(value), len(shapes))
            for key, item in value.items():
                # Reserve the slot first. A child may use the same key.
                column = columns.setdefault(key, [])
                slot = len(column)
                column.append(None)
                column[slot] = encode(item)
            return [shape]
        if isinstance(value, list):
            return [-1, *map(encode, value)]
        return value

    root = encode(report)
    return [list(shapes), columns, root]
