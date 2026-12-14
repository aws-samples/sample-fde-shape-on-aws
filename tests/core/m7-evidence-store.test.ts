import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createPartnerEvent,
  lifecycleEventObjectKey,
  writeLocalLifecycleEvent,
} from "../../packages/core/dist/index.js";

describe("M7 append-only evidence store", () => {
  it("uses a deterministic partitioned object key and idempotent local write", async () => {
    const event = createPartnerEvent({
      eventType: "SHAPE.AssetDiscovered",
      occurredAt: "2026-09-27T20:00:00Z",
      assetRef: "skill.invoice-triage@1.0.0",
      podAlias: "pod-north",
      engagementRef: "eng-a1b2c3d4",
      source: "SHAPE_MCP",
    });
    expect(lifecycleEventObjectKey(event)).toBe(
      `events/date=2026-09-27/${event.eventId}.json`,
    );

    const directory = await mkdtemp(join(tmpdir(), "shape-events-"));
    const first = await writeLocalLifecycleEvent(directory, event);
    const second = await writeLocalLifecycleEvent(directory, event);
    expect(first.status).toBe("RECORDED");
    expect(second.status).toBe("ALREADY_RECORDED");
    expect(JSON.parse(await readFile(first.path, "utf8"))).toEqual(event);
  });
});
