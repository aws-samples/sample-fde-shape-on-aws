import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { patchExportedP2PStrandsRuntime } from "../../scripts/patch-exported-p2p-strands-runtime.mjs";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

async function fixture(main: string) {
  const root = await mkdtemp(join(tmpdir(), "shape-export-patch-"));
  roots.push(root);
  const app = join(root, "app", "ShapeP2PStrandsAgent");
  await mkdir(app, { recursive: true });
  await writeFile(join(app, "main.py"), main);
  return root;
}

function exportedRuntime(extra = "") {
  return `\
import subprocess
import os

def shell(command: str, timeout: int = 300) -> dict:
    result = subprocess.run(
        command, shell=True, capture_output=True, text=True, timeout=timeout
    )
    return {"stdout": result.stdout, "stderr": result.stderr, "exit_code": result.returncode}

def file_operations(command: str, path: str) -> str:
    try:
        if command == "view":
            return path
        return "other"
    except Exception as e:
        return f"Error: {e}"

async def invoke(payload, context):
    session_id = getattr(context, 'session_id', 'default-session')
    agent = get_or_create_agent(session_id, _skill_plugins)
${extra}`;
}

describe("exported Strands runtime session telemetry patch", () => {
  it("adds session telemetry and hardens generated helper tools", async () => {
    const root = await fixture(exportedRuntime());

    const result = await patchExportedP2PStrandsRuntime({
      projectRoot: root,
    });
    const patched = await readFile(result.mainPath, "utf8");

    expect(result.changed).toBe(true);
    expect(patched).toContain(
      '    agent.trace_attributes["session.id"] = session_id\n',
    );
    expect(patched).toContain("shell=False");
    expect(patched).toContain(
      "Only the installed deterministic tolerance calculator",
    );
    expect(patched).toContain(
      "Only approved read-only skill files may be viewed",
    );
    expect(patched).not.toContain("command, shell=True");
  });

  it("is idempotent", async () => {
    const root = await fixture(exportedRuntime());
    await patchExportedP2PStrandsRuntime({ projectRoot: root });

    const result = await patchExportedP2PStrandsRuntime({
      projectRoot: root,
    });

    expect(result.changed).toBe(false);
  });

  it("fails closed when the native export shape is not recognized", async () => {
    const root = await fixture(
      "async def invoke(payload, context):\n    pass\n",
    );

    await expect(
      patchExportedP2PStrandsRuntime({ projectRoot: root }),
    ).rejects.toThrow("expected AgentCore session lookup");
  });
});
