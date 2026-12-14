import { afterEach, expect, test } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

test("deploys a fresh gh-pages tree without changing the source checkout", () => {
  const directory = mkdtempSync(join(tmpdir(), "modstep-pages-test-"));
  temporary.push(directory);
  const repo = join(directory, "repo");
  const remote = join(directory, "remote.git");
  const bin = join(directory, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--bare", "--quiet", remote]);
  git("init", "--quiet");
  git("config", "user.name", "ModStep Test");
  git("config", "user.email", "test@example.invalid");
  git("remote", "add", "origin", remote);
  mkdirSync(join(repo, "scripts"));
  copyFileSync(fileURLToPath(new URL("../scripts/deploy-pages.sh", import.meta.url)), join(repo, "scripts", "deploy-pages.sh"));
  writeFileSync(join(repo, ".gitignore"), "dist/\n");
  writeFileSync(join(repo, "source.txt"), "committed\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "source");
  writeFileSync(join(repo, "source.txt"), "uncommitted\n");
  writeFileSync(join(repo, "staged.txt"), "staged\n");
  git("add", "staged.txt");
  const initialStatus = git("status", "--porcelain");
  const initialHead = git("rev-parse", "HEAD");
  const npm = join(bin, "npm");
  writeFileSync(npm, `#!/bin/sh
set -eu
[ "$1" = run ] && [ "$2" = build ]
mkdir -p dist/assets
rm -f dist/assets/old.js dist/assets/new.js
printf '%s' "$DEPLOY_TEST_VERSION" > dist/index.html
printf '%s' "$DEPLOY_TEST_VERSION" > "dist/assets/$DEPLOY_TEST_VERSION.js"
`);
  chmodSync(npm, 0o755);
  const deploy = (version: string) => spawnSync("sh", ["scripts/deploy-pages.sh"], {
    cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEPLOY_TEST_VERSION: version },
  });
  const first = deploy("old");
  expect(first.status, first.stderr).toBe(0);
  expect(git("--git-dir", remote, "show", "gh-pages:index.html")).toBe("old");
  const second = deploy("new");
  expect(second.status, second.stderr).toBe(0);
  expect(git("--git-dir", remote, "show", "gh-pages:index.html")).toBe("new");
  expect(git("--git-dir", remote, "ls-tree", "-r", "--name-only", "gh-pages").split("\n"))
    .toEqual([".nojekyll", "assets/new.js", "index.html"]);
  expect(git("rev-parse", "gh-pages")).toBe(git("--git-dir", remote, "rev-parse", "gh-pages"));
  expect(git("rev-parse", "HEAD")).toBe(initialHead);
  expect(git("status", "--porcelain")).toBe(initialStatus);
  expect(readFileSync(join(repo, "source.txt"), "utf8")).toBe("uncommitted\n");

  git("worktree", "add", "--quiet", join(directory, "pages"), "gh-pages");
  const blocked = deploy("old");
  expect(blocked.status).not.toBe(0);
  expect(blocked.stderr).toContain("checked out in a worktree");
  expect(git("--git-dir", remote, "show", "gh-pages:index.html")).toBe("new");
});
