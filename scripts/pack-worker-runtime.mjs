#!/usr/bin/env node

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import rootPackage from "../package.json" with { type: "json" };

const root = process.cwd();
const distDir = join(root, "dist");
const packageName = `pi-worker-runtime-${rootPackage.version}`;
const stageDir = join(distDir, packageName);
const archivePath = join(distDir, `${packageName}.tar.gz`);

await run("npm", ["run", "worker:build"]);

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });
mkdirSync(join(stageDir, "bin"), { recursive: true });
mkdirSync(join(stageDir, "scripts"), { recursive: true });
mkdirSync(join(stageDir, "packages", "pi-worker"), { recursive: true });

cpSync(join(root, "bin", "pi-worker.js"), join(stageDir, "bin", "pi-worker.js"));
cpSync(join(root, "scripts", "pi-macos.sh"), join(stageDir, "scripts", "pi-macos.sh"));
cpSync(join(root, "scripts", "runtime-common.mjs"), join(stageDir, "scripts", "runtime-common.mjs"));
cpSync(join(root, "scripts", "runtime-setup-page.mjs"), join(stageDir, "scripts", "runtime-setup-page.mjs"));
cpSync(join(root, "packages", "pi-worker", "dist"), join(stageDir, "packages", "pi-worker", "dist"), { recursive: true });

writeFileSync(join(stageDir, "package.json"), JSON.stringify({
  name: "pi-worker-runtime",
  version: rootPackage.version,
  private: true,
  description: "Standalone Pi local worker runtime",
  license: rootPackage.license,
  bin: {
    "pi-worker": "bin/pi-worker.js",
  },
  scripts: {
    start: "node bin/pi-worker.js",
  },
  dependencies: pickDependencies([
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "ws",
  ]),
}, null, 2) + "\n", "utf8");

writeFileSync(join(stageDir, "install.sh"), `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required. Install it with Homebrew or from https://nodejs.org/." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required. It normally ships with Node.js." >&2
  exit 1
fi
npm install --omit=dev
echo "Pi worker runtime installed."
`, { mode: 0o755 });

writeFileSync(join(stageDir, "pi-worker-runtime.sh"), `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  echo "node_modules not found; running ./install.sh first..."
  ./install.sh
fi
exec node bin/pi-worker.js "$@"
`, { mode: 0o755 });

writeFileSync(join(stageDir, "README.md"), `# Pi Worker Runtime

This is the standalone runtime package for a Mac that executes local filesystem, shell, and AgentSession work for pi-web.

## First install

\`\`\`bash
./install.sh
\`\`\`

## Connect to a pi-web control plane

The easiest path is to open the Workers panel in pi-web on the web Mac, confirm the server URL, click "Create setup link", then run the generated command here:

\`\`\`bash
bash scripts/pi-macos.sh setup http://<web-mac-ip>:30146/api/workers/runtime-config/<id>
\`\`\`

The setup command fetches only the server URL and short-lived pairing token from the web Mac. It asks for the runtime workspace path and worker name locally on this Mac, then registers those values back to the web control plane.

You can also open a local runtime setup page on this Mac:

\`\`\`bash
bash scripts/pi-macos.sh runtime-ui
\`\`\`

If no saved runtime config exists, \`bash scripts/pi-macos.sh runtime\` opens the same local setup page.

Direct mode is still available:

\`\`\`bash
./pi-worker-runtime.sh --server http://<web-mac-ip>:30146 --cwd ~/Documents/my-project --name RuntimeMac
\`\`\`

Or use the macOS helper:

\`\`\`bash
bash scripts/pi-macos.sh runtime http://<web-mac-ip>:30146 --cwd ~/Documents/my-project
\`\`\`

After the first successful run, the helper saves server/cwd/name in \`~/.pi-web-macos-runtime.env\`, so reconnecting is usually:

\`\`\`bash
bash scripts/pi-macos.sh runtime
\`\`\`

If a pairing token was printed by the web UI or \`pi:web\`, add:

\`\`\`bash
--token pair_xxx
\`\`\`

After first pairing, the worker receives and reuses a long-lived secret when \`--secret-file\` is supplied:

\`\`\`bash
./pi-worker-runtime.sh --server http://<web-mac-ip>:30146 --cwd ~/Documents/my-project --name RuntimeMac --secret-file ~/.pi-worker-secret
\`\`\`
`, "utf8");

rmSync(archivePath, { force: true });
await run("tar", ["-czf", archivePath, "-C", distDir, packageName]);

console.log(`Worker runtime package written to ${archivePath}`);

function pickDependencies(names) {
  const result = {};
  for (const name of names) {
    const version = rootPackage.dependencies?.[name];
    if (!version) throw new Error(`Missing dependency in package.json: ${name}`);
    result[name] = version;
  }
  return result;
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { cwd: root, stdio: "inherit" });
    proc.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed with ${code}`)));
  });
}
