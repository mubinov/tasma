// The time zone of the machine.

import { readlinkSync } from "node:fs";
import { zoneFormat } from "../agents/reset-time.js";

function linkedZone(link: string): string | undefined {
  try {
    return /zoneinfo\/(.+)$/.exec(readlinkSync(link))?.[1];
  } catch {
    return undefined;
  }
}

/**
 * The zone that macOS is set to now. The runtime keeps the zone of the process
 * start, so it is only the answer when the link names no zone that `Intl` knows.
 */
export function currentZone(link = "/etc/localtime"): string {
  const zone = linkedZone(link);
  if (zone !== undefined && zoneFormat(zone) !== undefined) return zone;
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
