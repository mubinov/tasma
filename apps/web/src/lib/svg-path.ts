// What makes the data of an SVG path slow to draw.

export type PathMeasure = {
  /** The most times that one straight line can cross the path. */
  crossings: number;
  /** The moves and the closes. WebKit can draw one cap alone for each of them. */
  caps: number;
  /** No point of the path is further from the origin, and no arc has a larger radius. */
  size: number;
};

type Point = readonly [x: number, y: number];

/** The arguments: `n` is a number, and `f` is a flag, which can stand with no space after it. */
type Command = { args: string; crossings: number };

const COMMANDS: ReadonlyMap<string, Command> = new Map([
  ["M", { args: "nn", crossings: 0 }],
  ["L", { args: "nn", crossings: 1 }],
  ["H", { args: "n", crossings: 1 }],
  ["V", { args: "n", crossings: 1 }],
  ["Z", { args: "", crossings: 1 }],
  ["C", { args: "nnnnnn", crossings: 3 }],
  ["S", { args: "nnnn", crossings: 3 }],
  ["Q", { args: "nnnn", crossings: 2 }],
  ["T", { args: "nn", crossings: 2 }],
  ["A", { args: "nnnffnn", crossings: 3 }],
]);

/** The commands of the same kind. A smooth curve continues only a curve of its own kind. */
const CURVES: ReadonlyMap<string, string> = new Map([["C", "cubic"], ["S", "cubic"], ["Q", "quadratic"], ["T", "quadratic"]]);

/** The command that more numbers with no letter give: a repeated move is a line, and nothing can follow a `z`. */
const REPEATED: ReadonlyMap<string, string> = new Map([["M", "L"], ["m", "l"], ["Z", "?"], ["z", "?"]]);

/** A number with no sign, in the form that each browser reads. Its exponent can only make it smaller. */
export const NUMBER = "(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE]-\\d+)?";

const SPACE = "[ \\t\\r\\n]*";
const GAP = `${SPACE}(?:,${SPACE})?`;
const ARGUMENT = new RegExp(`([+-]?${NUMBER})${GAP}`, "y");
const FLAG = new RegExp(`([01])${GAP}`, "y");
const LETTER = new RegExp(`${SPACE}([a-z])${SPACE}`, "iy");
const LEADING_SPACE = new RegExp(`^${SPACE}`);

/** The numbers of a list with nothing else in it. */
export function readNumbers(list: string): number[] | undefined {
  const numbers: number[] = [];
  ARGUMENT.lastIndex = LEADING_SPACE.exec(list)![0].length;
  while (ARGUMENT.lastIndex < list.length) {
    const match = ARGUMENT.exec(list);
    if (match === null) {
      return undefined;
    }
    numbers.push(Number(match[1]));
  }
  return numbers;
}

/**
 * Reads the data as a browser does. Undefined when the data has an error.
 *
 * WebKit adds the steps of a path in 32 bits, so its points are not exactly the
 * points here. The difference is small only next to `size`: compare nothing
 * smaller, for example the length of one step, with a limit.
 */
export function measurePath(path: string): PathMeasure | undefined {
  let at = 0;
  const read = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    const match = pattern.exec(path);
    at += match?.[0].length ?? 0;
    return match?.[1];
  };

  let crossings = 0;
  let caps = 0;
  let reach = 0;
  let largestRadius = 0;
  let largestRatio = 0;
  let letter = read(LETTER);
  let start: Point = [0, 0];
  let current = start;
  let control: { kind: string; point: Point } | undefined;
  if (letter?.toUpperCase() !== "M") {
    return path === "" ? { crossings, caps, size: 0 } : undefined;
  }

  while (letter !== undefined) {
    const name = letter.toUpperCase();
    const command = COMMANDS.get(name);
    const values = Array.from(command?.args ?? "?", (kind) => Number(read(kind === "f" ? FLAG : ARGUMENT)));
    if (command === undefined || values.some(Number.isNaN)) {
      return undefined;
    }

    const [x, y] = current;
    const [originX, originY] = letter === name ? [0, 0] : current;
    const kind = CURVES.get(name);
    const points: Point[] = [];
    if (name === "S" || name === "T") {
      const [controlX, controlY] = control?.kind === kind ? control!.point : current;
      points.push([2 * x - controlX, 2 * y - controlY]);
    }
    if (name === "H") {
      points.push([originX + values[0]!, y]);
    } else if (name === "V") {
      points.push([x, originY + values[0]!]);
    } else if (name === "Z") {
      points.push(start);
    } else {
      for (let index = name === "A" ? 5 : 0; index < values.length; index += 2) {
        points.push([originX + values[index]!, originY + values[index + 1]!]);
      }
    }
    if (name === "A") {
      const [smaller, larger] = values.slice(0, 2).map(Math.abs).sort((one, other) => one - other) as [number, number];
      if (smaller > 0) {
        largestRadius = Math.max(largestRadius, larger);
        largestRatio = Math.max(largestRatio, larger / smaller);
      }
    }

    const end = points.at(-1)!;
    reach = Math.max(reach, ...points.map((point) => Math.hypot(...point)));
    crossings += command.crossings;
    caps += name === "M" || name === "Z" ? 1 : 0;
    control = kind === undefined ? undefined : { kind, point: points.at(-2)! };
    current = end;
    start = name === "M" ? end : start;
    letter = read(LETTER) ?? (at < path.length ? REPEATED.get(letter) ?? letter : undefined);
  }
  // A browser enlarges both radii in the same ratio when they are too small to
  // reach the end of the arc. The smaller one then is half of that distance at
  // most, and so not larger than the reach.
  return { crossings, caps, size: Math.max(reach, largestRadius, largestRatio * reach) };
}
