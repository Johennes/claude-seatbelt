#!/usr/bin/env node

// A launcher for claude-seatbelt: pick the profiles from a menu, fetch the
// tokens from the keychain, start the sandbox on the repository you are in.
// Meant to live on PATH as `csb`, through `pnpm link --global` or a symlink.

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

import { listProfiles, type ProfileSummary } from "./profiles.js";

/** The sandbox launcher, beside this file. */
const SEATBELT = path.join(import.meta.dirname, "claude-seatbelt.js");

/**
 * What is ticked when the menu opens. workspace-exec is left off: it makes
 * anything in the workspace executable, which is a decision for the session.
 */
const DEFAULT_PROFILES = [
  "unix",
  "clipboard",
  "gh",
  "git",
  "node",
  "node-modules-exec",
  "node-modules-writable",
  "rust",
  "rust-exec",
];

/** The keychain items the tokens are read from, saved with `security add-generic-password -s <name> -a "$USER" -w`. */
const CLAUDE_TOKEN_ITEM = "claude-seatbelt-claude-token";
const GH_TOKEN_ITEM = "claude-seatbelt-gh-token";

async function main(): Promise<void> {
  const profiles = listProfiles();
  const preset = process.env["CSB_PROFILES"];
  const selected = preset
    ? preset.split(/\s+/).filter(Boolean)
    : process.stdin.isTTY && process.stderr.isTTY
      ? await pickProfiles(profiles)
      : DEFAULT_PROFILES.filter((name) => profiles.some((profile) => profile.name === name));

  // The GitHub token only when the gh profile is on: inside the sandbox it is
  // readable by anything, so a session that does not need it should not carry it.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CSB_WORKSPACE: workspace(),
    CSB_PROFILES: selected.join(" "),
    CLAUDE_CODE_OAUTH_TOKEN: keychain(CLAUDE_TOKEN_ITEM),
  };
  if (selected.includes("gh")) env["GH_TOKEN"] = keychain(GH_TOKEN_ITEM);

  const child = spawn(process.execPath, [SEATBELT, ...process.argv.slice(2)], {
    env,
    stdio: "inherit",
  });
  child.on("exit", (status, signal) => {
    process.exit(signal ? 128 : (status ?? 1));
  });
}

/** The repository root when inside one, else the current directory. */
function workspace(): string {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : process.cwd();
}

/** A password out of the login keychain, or an exit saying which one is missing. */
function keychain(item: string): string {
  const result = spawnSync("security", ["find-generic-password", "-s", item, "-w"], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    console.error(
      `csb: no keychain item '${item}'. Save one with:\n` +
        `  security add-generic-password -s ${item} -a "$USER" -w`,
    );
    process.exit(1);
  }
  return result.stdout.trim();
}

// Sparingly coloured: a ticked profile bold green — the green `ls` and `git`
// use for "good", which reads where plain green is thin — the row under the
// cursor underlined, descriptions and key hints dim. Nothing under NO_COLOR.
const color = process.env["NO_COLOR"]
  ? { bold: "", dim: "", green: "", underline: "", reset: "" }
  : {
      bold: "\x1b[1m",
      dim: "\x1b[2m",
      green: "\x1b[1;32m",
      underline: "\x1b[4m",
      reset: "\x1b[0m",
    };

/**
 * `text` broken at spaces into lines of at most `room` columns. A word longer
 * than the room is cut rather than overflowed, since an overflowing row is what
 * the terminal would wrap on its own and so throw the layout off. No lines at
 * all when the room is too small for words to mean anything.
 */
function wrap(text: string, room: number): string[] {
  if (room < 8) return [];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    let rest = word;
    while (rest.length > room) {
      if (line) lines.push(line);
      lines.push(rest.slice(0, room));
      rest = rest.slice(room);
      line = "";
    }
    if (!line) line = rest;
    else if (line.length + 1 + rest.length <= room) line += ` ${rest}`;
    else {
      lines.push(line);
      line = rest;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A checkbox menu over the profiles, on stderr — stdout is Claude's. Up and
 * down move, space toggles, `a` ticks all, `n` none, enter confirms, `q` or
 * Ctrl-C quits. Resolves to the names ticked, in file order.
 */
function pickProfiles(profiles: ProfileSummary[]): Promise<string[]> {
  const checked = profiles.map((profile) => DEFAULT_PROFILES.includes(profile.name));
  let cursor = 0;
  const width = Math.max(...profiles.map((profile) => profile.name.length)) + 2;
  const { bold, dim, green, underline, reset } = color;

  // The menu lives on the terminal's alternate screen, drawn from the top-left
  // every time. Positioning relative to the cursor does not survive a resize:
  // the terminal re-wraps what is on screen and leaves the cursor wherever that
  // puts it, so a menu redrawn from there lands on the wrong rows and columns.
  // An absolute draw cannot drift, and leaving the alternate screen gives the
  // terminal back exactly as it was before the menu.
  const draw = (): void => {
    const columns = process.stderr.columns ?? 80;
    // The marker, a space, the box and the padding come to width + 6 columns;
    // a description longer than what is left wraps under itself.
    const indent = " ".repeat(width + 6);
    const lines = [
      ...wrap(
        "↑↓ move · space toggles · a all · n none · enter starts · q quits",
        columns - 12,
      ).map(
        (line, index) =>
          (index === 0 ? `  ${bold}Profiles${reset}  ` : " ".repeat(12)) + dim + line + reset,
      ),
      ...profiles.flatMap((profile, index) => {
        const style = `${checked[index] ? green : ""}${index === cursor ? underline : ""}`;
        const point = index === cursor ? `${bold}›${reset}` : " ";
        const box = `[${checked[index] ? "x" : " "}] ${profile.name}`;
        const pad = " ".repeat(width - profile.name.length);
        const [first = "", ...rest] = wrap(profile.description, columns - width - 7);
        return [
          `${point} ${style}${box}${reset}${pad}${dim}${first}${reset}`,
          ...rest.map((line) => `${indent}${dim}${line}${reset}`),
        ];
      }),
    ];
    // Home, every line cleared as it is written, then everything below cleared
    // too: a narrower terminal leaves nothing of the wider menu behind.
    process.stderr.write(`\x1b[H${lines.map((line) => `\x1b[2K${line}\n`).join("")}\x1b[J`);
  };

  const finish = (): void => {
    process.stderr.off("resize", draw);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    // Cursor back, and the screen as it was before the menu.
    process.stderr.write("\x1b[?25h\x1b[?1049l");
  };

  return new Promise((resolve) => {
    process.stderr.write("\x1b[?1049h\x1b[?25l");
    process.stderr.on("resize", draw);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    draw();
    process.stdin.on("data", (chunk: string) => {
      // Several keys can arrive in one chunk — two arrow presses in quick
      // succession do — so each is handled on its own: an escape sequence, or
      // a single character.
      // oxlint-disable-next-line no-control-regex -- ESC is what an arrow key sends.
      for (const key of chunk.match(/\x1b\[[A-Za-z]|[\s\S]/g) ?? []) {
        switch (key) {
          case "\x1b[A":
          case "k":
            cursor = Math.max(0, cursor - 1);
            break;
          case "\x1b[B":
          case "j":
            cursor = Math.min(profiles.length - 1, cursor + 1);
            break;
          case " ":
            checked[cursor] = !checked[cursor];
            break;
          case "a":
            checked.fill(true);
            break;
          case "n":
            checked.fill(false);
            break;
          case "\r":
          case "\n":
            draw();
            finish();
            resolve(profiles.filter((_, index) => checked[index]).map((profile) => profile.name));
            return;
          case "q":
          case "\x03":
            finish();
            process.exit(130);
        }
      }
      draw();
    });
  });
}

main().catch((error: unknown) => {
  console.error(`csb: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
