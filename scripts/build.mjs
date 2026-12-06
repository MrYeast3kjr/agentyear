import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "dist");
const tscBin = path.join(rootDir, "node_modules", "typescript", "bin", "tsc");

rmSync(distDir, { recursive: true, force: true });
execFileSync(process.execPath, [tscBin, "-p", path.join(rootDir, "tsconfig.build.json")], {
  cwd: rootDir,
  stdio: "inherit",
});

const assets = [
  ["src/pricing/rates.snapshot.json", "dist/pricing/rates.snapshot.json"],
  ["src/studio/template.html", "dist/studio/template.html"],
];

for (const [srcRel, dstRel] of assets) {
  const dstPath = path.join(rootDir, dstRel);
  mkdirSync(path.dirname(dstPath), { recursive: true });
  copyFileSync(path.join(rootDir, srcRel), dstPath);
}

// npm only marks bin targets executable on install; set it in dist so linked and packed builds run directly on POSIX.
if (process.platform !== "win32") {
  chmodSync(path.join(distDir, "cli.js"), 0o755);
}
