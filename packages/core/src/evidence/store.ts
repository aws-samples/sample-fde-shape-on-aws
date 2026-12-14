import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { canonicalizeJson } from "../canonical/index.js";
import { ShapeError } from "../errors.js";
import { assertPartnerLifecycleEvent } from "../events/index.js";
import { assertBoundary } from "../privacy/index.js";
import type { PartnerLifecycleEvent } from "../types/index.js";

export interface LocalEvidenceWriteResult {
  path: string;
  status: "ALREADY_RECORDED" | "RECORDED";
}

export function lifecycleEventObjectKey(event: PartnerLifecycleEvent): string {
  assertPartnerLifecycleEvent(event);
  const date = event.occurredAt.slice(0, 10);
  return `events/date=${date}/${event.eventId}.json`;
}

export async function writeLocalLifecycleEvent(
  directory: string,
  event: PartnerLifecycleEvent,
): Promise<LocalEvidenceWriteResult> {
  assertPartnerLifecycleEvent(event);
  assertBoundary(event, { partnerEvent: true });
  const path = resolve(directory, `${event.eventId}.json`);
  const serialized = `${canonicalizeJson(event)}\n`;
  await mkdir(dirname(path), { recursive: true });
  if (existsSync(path)) {
    if ((await readFile(path, "utf8")) !== serialized) {
      throw new ShapeError(
        "E_CONFLICT",
        "The lifecycle event path already contains a different event body.",
      );
    }
    return { path, status: "ALREADY_RECORDED" };
  }
  await writeFile(path, serialized, { encoding: "utf8", flag: "wx" });
  return { path, status: "RECORDED" };
}
