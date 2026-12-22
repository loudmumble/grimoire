/* eslint-disable no-console -- e2e harness output is intentional */
// Runs every end-to-end suite, also after one fails, and lists the failures
// at the end.
//
//   npm run build:all
//   xvfb-run -a npm run test:e2e
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SUITES = [
  "smoke",
  "window-close-dataloss-repro",
  "vault-search-repro",
  "context-menu-parity",
  "reading-edit-parity",
  "link-heading-split",
  "cloud-sync",
  "code-blocks",
  "editing",
  "files",
  "modes",
  "panels",
  "views",
  "attachments",
];

const failed = SUITES.filter((name) => {
  const file = fileURLToPath(new URL(`./${name}.mjs`, import.meta.url));
  return spawnSync(process.execPath, [file], { stdio: "inherit" }).status !== 0;
});
console.log(failed.length ? `[e2e] FAILED: ${failed.join(", ")}` : `[e2e] all ${SUITES.length} suites passed`);
process.exit(failed.length ? 1 : 0);
