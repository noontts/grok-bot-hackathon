import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function tsc(args, cwd, packageDir) {
  const bin = join(packageDir, "node_modules", "typescript", "bin", "tsc");
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

tsc(["-p", "convex", "--noEmit"], root, root);
tsc(["-b"], root, root);

function checkPackage(dir) {
  const packageDir = join(root, dir);
  if (!existsSync(join(packageDir, "node_modules"))) {
    console.log(`skip ${dir} (node_modules not installed)`);
    return;
  }
  tsc(["--noEmit"], packageDir, packageDir);
}

checkPackage("mcp");
checkPackage("examples/grok-agent");
