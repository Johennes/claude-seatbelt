// What the rust and rust-exec profiles add on a machine with a rustup
// toolchain under $HOME, which is where rustup puts one and what the profile
// reaches. Integration rather than unit: the probes compile and link, so they
// need a toolchain and the developer tools' linker, and a CI runner's
// toolchain is not where this profile looks for one.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { before, describe, it } from "node:test";

import {
  inHome,
  makeDir,
  type SandboxResult,
  sandboxProbe,
  warnSkip,
  writeFile,
} from "../helpers.ts";

const cargoHome = inHome(".cargo");
const rustupHome = inHome(".rustup");

/**
 * A skip reason when the `cargo` on PATH is not the rustup proxy under $HOME,
 * and undefined when it is. A Homebrew cargo is readable without the profile,
 * which would make the "not selected" probe pass for the wrong reason.
 */
function skipUnlessCargoIsUnderHome(): string | undefined {
  const which = spawnSync("sh", ["-c", "command -v cargo"], { encoding: "utf8" });
  const cargo = which.status === 0 ? which.stdout.trim() : "";
  if (cargo.startsWith(`${cargoHome}${path.sep}`)) return undefined;
  return warnSkip(`cargo is not under ~/.cargo on this machine (${cargo || "none on PATH"})`);
}

/** Whether a cargo subcommand provided by a rustup component is installed. */
function hasCargoSubcommand(name: string): boolean {
  return spawnSync("cargo", [name, "--version"], { encoding: "utf8" }).status === 0;
}

/**
 * A crate with no dependencies, so that nothing is fetched: a library with a
 * doctest, a binary, a unit test and a build script. The build script is what
 * makes `cargo build` an exec of something under target/, and the doctest is
 * what makes `cargo test` an exec of something under $TMPDIR.
 */
function makeCrate(name: string): string {
  const crate = makeDir(name);
  writeFile(
    path.join(crate, "Cargo.toml"),
    ["[package]", `name = "${name}"`, 'version = "0.1.0"', 'edition = "2021"', ""].join("\n"),
  );
  // Formatted as rustfmt would have it, since `cargo fmt --check` is a probe.
  writeFile(
    path.join(crate, "build.rs"),
    'fn main() {\n    println!("cargo:rustc-env=PROBE_BUILD_SCRIPT=ran");\n}\n',
  );
  writeFile(
    path.join(crate, "src", "lib.rs"),
    [
      "/// ```",
      `/// assert_eq!(${name}::add_one(1), 2);`,
      "/// ```",
      "pub fn add_one(x: i32) -> i32 {",
      "    x + 1",
      "}",
      "",
      "#[cfg(test)]",
      "mod tests {",
      "    #[test]",
      "    fn adds() {",
      "        assert_eq!(super::add_one(1), 2);",
      "    }",
      "}",
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(crate, "src", "main.rs"),
    'fn main() {\n    println!("{}", env!("PROBE_BUILD_SCRIPT"));\n}\n',
  );
  return crate;
}

describe("the rust and rust-exec profiles", { skip: skipUnlessCargoIsUnderHome() }, () => {
  let sandbox: SandboxResult;
  const crate = makeCrate("rust_ws");

  before(() => {
    sandbox = sandboxProbe({
      extraDomains: "",
      cwd: crate,
      env: { CSB_PROFILES: "rust rust-exec" },
      script: [
        `p cargo_resolves 'command -v cargo'`,
        `p read_cargo_home  'ls "${cargoHome}"'`,
        `p write_cargo_home 'touch "${cargoHome}/probe"'`,
        `p read_rustup_home  'ls "${rustupHome}"'`,
        `p write_rustup_home 'touch "${rustupHome}/probe"'`,
        // Compiles, links through cc, and runs the build script from target/.
        `p cargo_build 'cargo build'`,
        // The binary the build script fed, run from target/.
        `p cargo_run 'cargo run -q | grep -q ran'`,
        // The unit test from target/, and the doctest from $TMPDIR.
        `p cargo_test_unit 'cargo test --lib'`,
        `p cargo_test_doc  'cargo test --doc'`,
        `p cargo_clippy 'cargo clippy'`,
        `p cargo_fmt    'cargo fmt --check'`,
      ].join("\n"),
    });
  });

  it("the sandbox ran and reported", () => {
    assert.equal(sandbox.status, 0);
  });

  it("cargo is on PATH", () => {
    assert.equal(sandbox.probe("cargo_resolves"), "allowed");
  });

  // Reading is enough for a build whose dependencies were fetched outside the
  // sandbox, and the sources in the registry are what the host compiles next.
  it("the cargo home is readable, and not writable", () => {
    assert.equal(sandbox.probe("read_cargo_home"), "allowed");
    assert.equal(sandbox.probe("write_cargo_home"), "denied");
  });

  it("the rustup home is readable, and not writable", () => {
    assert.equal(sandbox.probe("read_rustup_home"), "allowed");
    assert.equal(sandbox.probe("write_rustup_home"), "denied");
  });

  it("cargo build links and runs the build script", () => {
    assert.equal(sandbox.probe("cargo_build"), "allowed");
  });

  it("cargo run starts the binary", () => {
    assert.equal(sandbox.probe("cargo_run"), "allowed");
  });

  it("cargo test runs the unit tests", () => {
    assert.equal(sandbox.probe("cargo_test_unit"), "allowed");
  });

  it("cargo test runs the doctests", () => {
    assert.equal(sandbox.probe("cargo_test_doc"), "allowed");
  });

  it(
    "cargo clippy runs",
    { skip: !hasCargoSubcommand("clippy") && warnSkip("clippy not installed") },
    () => {
      assert.equal(sandbox.probe("cargo_clippy"), "allowed");
    },
  );

  it(
    "cargo fmt runs",
    { skip: !hasCargoSubcommand("fmt") && warnSkip("rustfmt not installed") },
    () => {
      assert.equal(sandbox.probe("cargo_fmt"), "allowed");
    },
  );
});

// The rust profile alone compiles; what it compiled does not start. That is
// rust-exec's grant, and it is a separate profile so that it is chosen.
describe("the rust profile without rust-exec", { skip: skipUnlessCargoIsUnderHome() }, () => {
  let sandbox: SandboxResult;
  const crate = makeCrate("rust_ro_ws");

  before(() => {
    sandbox = sandboxProbe({
      extraDomains: "",
      cwd: crate,
      env: { CSB_PROFILES: "rust" },
      script: [
        `p cargo_resolves 'command -v cargo'`,
        // Stops at the build script, which is the first thing under target/
        // that has to run.
        `p cargo_build 'cargo build'`,
        `p cargo_fmt 'cargo fmt --check'`,
      ].join("\n"),
    });
  });

  it("the sandbox ran and reported", () => {
    assert.equal(sandbox.status, 0);
  });

  it("cargo is on PATH", () => {
    assert.equal(sandbox.probe("cargo_resolves"), "allowed");
  });

  it("the build stops at the build script", () => {
    assert.equal(sandbox.probe("cargo_build"), "denied");
  });

  it(
    "rustfmt still runs",
    { skip: !hasCargoSubcommand("fmt") && warnSkip("rustfmt not installed") },
    () => {
      assert.equal(sandbox.probe("cargo_fmt"), "allowed");
    },
  );
});

describe("the rust profile, not selected", { skip: skipUnlessCargoIsUnderHome() }, () => {
  it("cargo is out of reach without the profile", () => {
    const sandbox = sandboxProbe({
      extraDomains: "",
      cwd: makeDir("rust-none-ws"),
      script: [`p cargo_resolves 'command -v cargo'`, `p read_cargo_home 'ls "${cargoHome}"'`].join(
        "\n",
      ),
    });
    assert.equal(sandbox.probe("cargo_resolves"), "denied");
    assert.equal(sandbox.probe("read_cargo_home"), "denied");
  });
});
