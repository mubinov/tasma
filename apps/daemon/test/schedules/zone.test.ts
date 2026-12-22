import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { currentZone } from "../../src/schedules/zone.js";

const PROCESS_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A zone that is not the zone of the process. */
const OTHER_ZONE = PROCESS_ZONE === "Asia/Tokyo" ? "Europe/Helsinki" : "Asia/Tokyo";

async function link(target?: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "tasma-zone-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "localtime");
  if (target !== undefined) await symlink(target, path);
  return path;
}

describe("currentZone", () => {
  it("gives the zone that the link names, and sees a change of the link", async () => {
    const path = await link(`/var/db/timezone/zoneinfo/${OTHER_ZONE}`);
    expect(currentZone(path)).toBe(OTHER_ZONE);

    await rm(path);
    await symlink("/usr/share/zoneinfo/America/Chicago", path);
    expect(currentZone(path)).toBe("America/Chicago");
  });

  it.each([
    ["there is no link", undefined],
    ["the target has no zoneinfo part", `/srv/zones/${OTHER_ZONE}`],
    ["the target names no zone", "/usr/share/zoneinfo/"],
    ["Intl does not know the zone", "/usr/share/zoneinfo/Mars/Olympus_Mons"],
  ])("gives the zone of the process when %s", async (_name, target) => {
    expect(currentZone(await link(target))).toBe(PROCESS_ZONE);
  });
});
