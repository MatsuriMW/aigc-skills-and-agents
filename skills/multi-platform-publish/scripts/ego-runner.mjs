import { spawnSync } from "node:child_process";

/**
 * Execute an ESM snippet inside `ego-browser nodejs` via stdin and return parsed JSON from the last JSON line.
 */
export function runEgo(script, timeoutMs = 240_000) {
  const res = spawnSync("ego-browser", ["nodejs"], {
    input: script,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  const stdout = String(res.stdout || "").trim();
  const stderr = String(res.stderr || "").trim();
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`ego-browser exited with code ${res.status}: ${stderr || stdout}`);
  }
  // ego-browser nodejs emits script console.log output on stderr in non-TTY subprocesses.
  const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
  const lines = combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("{") || lines[i].startsWith("[")) {
      try {
        return JSON.parse(lines[i]);
      } catch {}
    }
  }
  const firstBrace = combined.indexOf("{");
  if (firstBrace >= 0) {
    return JSON.parse(combined.slice(firstBrace));
  }
  throw new Error(`ego-browser returned non-JSON output: ${combined.slice(0, 400)}`);
}

/**
 * Parse `--flag value` and boolean `--flag` CLI arguments.
 */
export function parseFlags(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}
