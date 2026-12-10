import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "../..");

test("setup.mjs 与 uninstall.mjs 在沙盒配置目录中无损增量安装并干净卸载", async () => {
  const { runSetup } = (await import(path.join(PROJECT_ROOT, "scripts/setup.mjs"))) as {
    runSetup: (opts: Record<string, unknown>) => {
      nodeBin: string;
      distEntry: string;
      mcpConfigPath: string;
      rulePath: string | null;
      skillPath: string | null;
    };
  };
  const { runUninstall } = (await import(path.join(PROJECT_ROOT, "scripts/uninstall.mjs"))) as {
    runUninstall: (opts: Record<string, unknown>) => {
      removedMcpEntry: boolean;
      removedRule: boolean;
      removedSkill: boolean;
    };
  };

  const sandboxConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-setup-test-"));
  try {
    // 预置一个用户已有的 MCP 服务，验证安装与卸载均不破坏原有配置
    const mcpCfgPath = path.join(sandboxConfigDir, "mcp_config.json");
    fs.writeFileSync(
      mcpCfgPath,
      JSON.stringify(
        {
          mcpServers: {
            "existing-server": { command: "/usr/bin/env", args: ["echo"] },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const setupRes = runSetup({
      configDir: sandboxConfigDir,
      projectRoot: PROJECT_ROOT,
      skipBuild: true,
      skipTest: true,
    });

    const installedCfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8"));
    assert.deepEqual(installedCfg.mcpServers["existing-server"], {
      command: "/usr/bin/env",
      args: ["echo"],
    });
    assert.equal(installedCfg.mcpServers["conversation-renamer"].command, setupRes.nodeBin);
    assert.equal(
      fs.realpathSync(installedCfg.mcpServers["conversation-renamer"].command),
      fs.realpathSync(process.execPath),
    );
    assert.equal(
      installedCfg.mcpServers["conversation-renamer"].args[0],
      path.join(PROJECT_ROOT, "dist", "src", "index.js"),
    );
    assert.ok(setupRes.rulePath && fs.existsSync(setupRes.rulePath));
    assert.ok(setupRes.skillPath && fs.existsSync(setupRes.skillPath));

    const uninstallRes = runUninstall({ configDir: sandboxConfigDir });
    assert.equal(uninstallRes.removedMcpEntry, true);
    assert.equal(uninstallRes.removedRule, true);
    assert.equal(uninstallRes.removedSkill, true);

    const afterUninstallCfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8"));
    assert.equal(afterUninstallCfg.mcpServers["conversation-renamer"], undefined);
    assert.deepEqual(afterUninstallCfg.mcpServers["existing-server"], {
      command: "/usr/bin/env",
      args: ["echo"],
    });
    assert.equal(fs.existsSync(setupRes.rulePath!), false);
    assert.equal(fs.existsSync(setupRes.skillPath!), false);
  } finally {
    fs.rmSync(sandboxConfigDir, { recursive: true, force: true });
  }
});

test("resolveNodeBin 在 macOS/Linux 上优先保留稳定软链路径，并支持显式覆盖与 Windows 回退", async () => {
  const { resolveNodeBin, runSetup } = (await import(path.join(PROJECT_ROOT, "scripts/setup.mjs"))) as {
    resolveNodeBin: (opts?: Record<string, unknown>) => string;
    runSetup: (opts: Record<string, unknown>) => {
      nodeBin: string;
    };
  };

  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-node-bin-test-")));
  try {
    const cellarBinDir = path.join(tempRoot, "Cellar", "node", "26.14.0_2", "bin");
    const cellarNode = path.join(cellarBinDir, "node");
    const stableBinDir = path.join(tempRoot, "bin");
    const stableNode = path.join(stableBinDir, "node");
    const otherBinDir = path.join(tempRoot, "other", "bin");
    const otherNode = path.join(otherBinDir, "node");

    fs.mkdirSync(cellarBinDir, { recursive: true });
    fs.mkdirSync(stableBinDir, { recursive: true });
    fs.mkdirSync(otherBinDir, { recursive: true });
    fs.writeFileSync(cellarNode, "", "utf8");
    fs.writeFileSync(otherNode, "", "utf8");
    fs.symlinkSync(path.relative(stableBinDir, cellarNode), stableNode);

    assert.equal(
      resolveNodeBin({
        execPath: cellarNode,
        platform: "darwin",
        envPath: `${otherBinDir}${path.delimiter}${stableBinDir}`,
        fallbackCandidates: [],
      }),
      stableNode,
    );

    assert.equal(
      resolveNodeBin({
        execPath: cellarNode,
        platform: "darwin",
        envPath: `${cellarBinDir}${path.delimiter}${stableBinDir}`,
        fallbackCandidates: [],
      }),
      stableNode,
    );

    assert.equal(
      resolveNodeBin({
        execPath: cellarNode,
        platform: "darwin",
        envPath: "",
        fallbackCandidates: [stableNode],
      }),
      stableNode,
    );

    assert.equal(
      resolveNodeBin({
        execPath: otherNode,
        platform: "darwin",
        envPath: stableBinDir,
        fallbackCandidates: [],
      }),
      otherNode,
    );

    assert.equal(
      resolveNodeBin({
        execPath: "C:\\Program Files\\nodejs\\node.exe",
        platform: "win32",
        envPath: "",
      }),
      "C:\\Program Files\\nodejs\\node.exe",
    );

    const sandboxConfigDir = path.join(tempRoot, "config");
    fs.mkdirSync(sandboxConfigDir, { recursive: true });
    const distDir = path.join(tempRoot, "proj", "dist", "src");
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.js"), "", "utf8");

    const customRes = runSetup({
      configDir: sandboxConfigDir,
      projectRoot: path.join(tempRoot, "proj"),
      nodeBin: "/custom/node",
      installRule: false,
      installSkill: false,
      skipBuild: true,
      skipTest: true,
    });
    assert.equal(customRes.nodeBin, "/custom/node");
    const cfg = JSON.parse(fs.readFileSync(path.join(sandboxConfigDir, "mcp_config.json"), "utf8"));
    assert.equal(cfg.mcpServers["conversation-renamer"].command, "/custom/node");
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
