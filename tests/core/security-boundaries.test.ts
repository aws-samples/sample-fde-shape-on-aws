import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  artifactResourceLimits,
  extractArtifactBundle,
  fetchExactS3Artifact,
  inspectCustomer,
  sha256Bytes,
  type ArtifactBundle,
} from "../../packages/core/dist/index.js";

function bundle(files: Record<string, string>): ArtifactBundle {
  return {
    schemaVersion: "shape.artifact-bundle.v1",
    files: Object.entries(files).map(([path, content]) => ({
      path,
      sha256: sha256Bytes(content),
      contentBase64: Buffer.from(content).toString("base64"),
    })),
  };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-security-"));
  const inside = join(root, "inside");
  const outside = join(root, "outside");
  await mkdir(inside);
  await mkdir(outside);
  await writeFile(join(inside, "README.md"), "Synthetic authorized project.");
  await writeFile(join(outside, "README.md"), "Synthetic aws-cdk-lib marker.");
  return { root, inside, outside };
}

describe("inspection and extraction filesystem boundaries", () => {
  it("rejects inspection through parent and leaf links and a linked root", async () => {
    const { root, inside, outside } = await fixture();
    await symlink(outside, join(inside, "linked"), "dir");
    await symlink(join(outside, "README.md"), join(inside, "leaf.md"));
    await symlink(inside, join(root, "linked-root"), "dir");
    const inspect = (repoRoot: string, allowlist: string[]) =>
      inspectCustomer({
        repoRoot,
        allowlist,
        confirmedByAlias: "test-operator",
        useCaseAlias: "synthetic-review",
      });
    expect(inspect(inside, ["README.md"]).infrastructure).toEqual([]);
    for (const path of ["linked/README.md", "linked/*.md", "leaf.md"])
      expect(() => inspect(inside, [path])).toThrow(/symbolic links/);
    expect(() => inspect(join(root, "linked-root"), ["README.md"])).toThrow(
      /symbolic links/,
    );
  });

  it("rejects linked extraction parents before creating even an earlier valid file", async () => {
    const { inside, outside } = await fixture();
    await symlink(outside, join(inside, "linked"), "dir");
    await expect(
      extractArtifactBundle(
        bundle({ "a-valid.txt": "safe", "linked/new.txt": "synthetic" }),
        inside,
      ),
    ).rejects.toThrow(/symbolic links/);
    expect(await readdir(inside)).toEqual(["README.md", "linked"]);
    expect(await readdir(outside)).toEqual(["README.md"]);
  });

  it("rejects a linked extraction root and preserves existing files", async () => {
    const { root, inside, outside } = await fixture();
    await symlink(outside, join(root, "linked-root"), "dir");
    await expect(
      extractArtifactBundle(
        bundle({ "new.txt": "test" }),
        join(root, "linked-root"),
      ),
    ).rejects.toThrow(/symbolic links/);
    await expect(
      extractArtifactBundle(
        bundle({ "new.txt": "test" }),
        join(root, "linked-root", "missing", "destination"),
      ),
    ).rejects.toThrow(/symbolic links/);
    expect(await readdir(outside)).toEqual(["README.md"]);
    await expect(
      extractArtifactBundle(bundle({ "README.md": "changed" }), inside),
    ).rejects.toThrow(/never overwrites/);
    expect(await readFile(join(inside, "README.md"), "utf8")).toBe(
      "Synthetic authorized project.",
    );
  });

  it("extracts valid nested bytes and rejects limits before creating the destination", async () => {
    const { root } = await fixture();
    const destination = join(root, "new-destination");
    await expect(
      extractArtifactBundle(bundle({ "a.txt": "1234" }), destination, {
        maxBundleBytes: 3,
      }),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    await expect(
      extractArtifactBundle(
        bundle({ "a.txt": "a", "b.txt": "b" }),
        destination,
        { maxFiles: 1 },
      ),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    expect(await readdir(root)).not.toContain("new-destination");
    const result = await extractArtifactBundle(
      bundle({ "nested/a.txt": "1234" }),
      destination,
      { maxBundleBytes: 4, maxFiles: 1 },
    );
    expect(result.files).toEqual(["nested/a.txt"]);
    expect(await readFile(join(destination, "nested/a.txt"), "utf8")).toBe(
      "1234",
    );
  });
});

describe("bounded artifact retrieval", () => {
  const reference = {
    bucket: "synthetic-artifacts",
    key: "artifacts/test",
    versionId: "test-version",
    digest: sha256Bytes("abcd"),
  };
  it("bounds strings, byte arrays and streams and accepts exact-limit bytes", async () => {
    for (const body of ["abcd", Buffer.from("abcd")]) {
      await expect(
        fetchExactS3Artifact(
          reference,
          { getObject: async () => ({ body, versionId: reference.versionId }) },
          { maxArtifactBytes: 3 },
        ),
      ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    }
    let streamClosed = false;
    async function* stream() {
      try {
        yield Buffer.from("ab");
        yield Buffer.from("cd");
        throw new Error("A bounded reader must not consume this part.");
      } finally {
        streamClosed = true;
      }
    }
    await expect(
      fetchExactS3Artifact(
        reference,
        {
          getObject: async () => ({
            body: stream(),
            versionId: reference.versionId,
          }),
        },
        { maxArtifactBytes: 3 },
      ),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    expect(streamClosed).toBe(true);
    const result = await fetchExactS3Artifact(
      reference,
      {
        getObject: async () => ({
          body: Buffer.from("abcd"),
          versionId: reference.versionId,
        }),
      },
      { maxArtifactBytes: 4 },
    );
    expect(Buffer.from(result.bytes).toString()).toBe("abcd");
  });

  it("rejects an unbounded transform without invoking it", async () => {
    let called = false;
    const unboundedReader = {
      getObject: async () => ({
        versionId: reference.versionId,
        body: {
          transformToByteArray: async () => {
            called = true;
            return Buffer.from("abcd");
          },
        },
      }),
    };
    // @ts-expect-error Untyped host inputs must also fail closed at runtime.
    const result = fetchExactS3Artifact(reference, unboundedReader);
    await expect(result).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    expect(called).toBe(false);
  });

  it("bounds tiny-chunk streams and times out an endless empty stream", async () => {
    async function* tiny() {
      for (const value of Buffer.from("abcd")) yield Uint8Array.of(value);
    }
    const result = await fetchExactS3Artifact(
      reference,
      {
        getObject: async () => ({
          body: tiny(),
          versionId: reference.versionId,
        }),
      },
      { maxArtifactBytes: 4 },
    );
    expect(Buffer.from(result.bytes).toString()).toBe("abcd");
    async function* empty() {
      while (true) yield new Uint8Array(0);
    }
    await expect(
      fetchExactS3Artifact(
        reference,
        {
          getObject: async () => ({
            body: empty(),
            versionId: reference.versionId,
          }),
        },
        { readTimeoutMs: 20 },
      ),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
  });

  it("times out stalled retrieval and aborts the reader signal", async () => {
    let signal: AbortSignal | undefined;
    await expect(
      fetchExactS3Artifact(
        reference,
        {
          getObject: async (input) => {
            signal = input.abortSignal;
            return new Promise<never>(() => {});
          },
        },
        { readTimeoutMs: 20 },
      ),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    expect(signal?.aborted).toBe(true);
  });

  it("rejects invalid operator limits", () => {
    for (const value of [0, -1, Number.POSITIVE_INFINITY, 1.5])
      expect(() => artifactResourceLimits({ maxFiles: value })).toThrow(
        /positive safe integers/,
      );
  });
});
