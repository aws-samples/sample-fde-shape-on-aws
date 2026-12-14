import { readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";

const forbidden = [
  "/examples/",
  "/reference/",
  "/profiles/",
  "/scripts/",
  "/recording/",
  "shape_session",
  "shape_root",
  "session.md",
  "p2p",
  "sap",
];

describe("standalone SHAPE boundary", () => {
  it("pins Node types to the minimum supported runtime major", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    const minimumMajor = Number(manifest.engines.node.match(/^>=(\d+)\./)?.[1]);
    const pin = manifest.devDependencies["@types/node"];
    expect(Number.isSafeInteger(minimumMajor)).toBe(true);
    expect(pin).toMatch(new RegExp(`^${minimumMajor}\\.\\d+\\.\\d+$`));
    expect(lock.packages[""].devDependencies["@types/node"]).toBe(pin);
    expect(lock.packages["node_modules/@types/node"].version).toBe(pin);
  });

  it("keeps reference implementation imports out of SHAPE packages", () => {
    const files = globSync("packages/*/src/**/*.ts");
    const violations = files.filter((file) => {
      const source = readFileSync(file, "utf8").toLowerCase();
      return forbidden.some((term) => source.includes(term));
    });
    expect(violations).toEqual([]);
  });
});
