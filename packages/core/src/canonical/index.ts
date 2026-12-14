export class CanonicalJsonError extends TypeError {
  constructor(
    message: string,
    public readonly path: string,
  ) {
    super(`${message} at ${path}`);
    this.name = "CanonicalJsonError";
  }
}

function childPath(parent: string, segment: string): string {
  if (/^(?:0|[1-9]\d*)$/.test(segment)) {
    return `${parent}[${segment}]`;
  }
  return `${parent}.${segment}`;
}

function serialize(
  value: unknown,
  path: string,
  ancestors: Set<object>,
): string {
  if (value === null) {
    return "null";
  }

  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new CanonicalJsonError(
          "Non-finite numbers are not JSON values",
          path,
        );
      }
      return JSON.stringify(value);
    case "undefined":
    case "function":
    case "symbol":
    case "bigint":
      throw new CanonicalJsonError(
        `Unsupported JSON value type: ${typeof value}`,
        path,
      );
    case "object":
      break;
  }

  if (ancestors.has(value)) {
    throw new CanonicalJsonError("Cyclic values cannot be canonicalized", path);
  }
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const entries: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          throw new CanonicalJsonError(
            "Sparse arrays are not valid canonical JSON",
            childPath(path, String(index)),
          );
        }
        entries.push(
          serialize(value[index], childPath(path, String(index)), ancestors),
        );
      }
      return `[${entries.join(",")}]`;
    }

    const prototype = Object.getPrototypeOf(value) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new CanonicalJsonError(
        "Only plain objects and arrays can be canonicalized",
        path,
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new CanonicalJsonError(
        "Symbol-keyed properties are not valid JSON",
        path,
      );
    }

    const objectValue = value as Record<string, unknown>;
    const entries = Object.keys(objectValue)
      .sort()
      .map((key) => {
        const serialized = serialize(
          objectValue[key],
          childPath(path, key),
          ancestors,
        );
        return `${JSON.stringify(key)}:${serialized}`;
      });
    return `{${entries.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Serializes the practical JSON data model using RFC 8785 key ordering and
 * ECMAScript JSON primitive encoding.
 */
export function canonicalizeJson(value: unknown): string {
  return serialize(value, "$", new Set<object>());
}
