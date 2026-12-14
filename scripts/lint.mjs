import { readFileSync } from "node:fs";
import { globSync } from "node:fs";

const files = globSync("{packages,tests,scripts,integrations}/**/*.{ts,mjs}");
const failures = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  if (source.includes("\t")) failures.push(`${file}: contains a tab`);
  if (/[ \t]+$/m.test(source)) failures.push(`${file}: trailing whitespace`);
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
