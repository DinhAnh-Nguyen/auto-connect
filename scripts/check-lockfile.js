/* global console, process, URL */
// Fails when package-lock.json is missing entries for optional dependencies.
// npm on Windows can prune other-platform optional packages (e.g. rolldown's
// linux/darwin bindings) from the lockfile; `npm ci` on those platforms then breaks.
import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const packages = lock.packages ?? {};

/** Where npm would resolve `name` from the package at `parentPath`. */
function candidates(parentPath, name) {
  const paths = [];
  let dir = parentPath;
  for (;;) {
    paths.push(dir ? `${dir}/node_modules/${name}` : `node_modules/${name}`);
    const cut = dir.lastIndexOf("/node_modules/");
    if (cut === -1) {
      if (dir === "") break;
      dir = "";
    } else {
      dir = dir.slice(0, cut);
    }
  }
  return paths;
}

const missing = [];
for (const [path, pkg] of Object.entries(packages)) {
  for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
    if (!candidates(path, name).some((p) => p in packages)) {
      missing.push(`${name} (optional dependency of ${path || "root"})`);
    }
  }
}

if (missing.length > 0) {
  console.error("package-lock.json is missing optional platform packages:");
  for (const m of missing) console.error(`  - ${m}`);
  console.error(
    "npm on Windows prunes these. Restore them: take the lockfile from main and add only your new entries, or regenerate it on Linux/macOS.",
  );
  process.exit(1);
}
console.log("package-lock.json: all optional dependencies present");
