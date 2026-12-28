// Taking out the Home Assistant that used to come with Promptly
// (scripts/old-home.sh and .ps1), on a made-up Docker: node --test scripts/old-home.test.mjs
// Nothing here talks to the real Docker or runs the installer or updater.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "promptly-old-home-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const HA = "ghcr.io/home-assistant/home-assistant:2026.11.1";
const MA = "ghcr.io/music-assistant/server:2.10.12";
const BOX = "promptly-home-connector:local";

// ---------------------------------------------------- a Docker made of a file
fs.writeFileSync(path.join(TMP, "docker.mjs"), `
import fs from "node:fs";
const at = process.env.FAKE_DOCKER, w = JSON.parse(fs.readFileSync(at, "utf8"));
const a = process.argv.slice(2), is = (...x) => x.every((v, i) => a[i] === v), last = a.at(-1);
const c = w.containers.find((x) => x.name === last);
w.did.push(a.join(" "));
let code = 0, out = "";
if (is("compose", "config")) { if (w.noCompose) code = 1; else out = "name: promptly\\nservices:\\n  backend: {}\\n  x:\\n    name: other\\n"; }
else if (is("inspect")) {
  if (!c) code = 1;
  else if (a.includes("--format")) out = (c.labels["com.docker.compose.project"] ?? "") + "\\n";
  else out = JSON.stringify([{ Name: "/" + c.name, Config: { Labels: c.labels } }], null, 2);
}
else if (is("stop")) { if (!c) code = 1; else c.running = false; }
else if (is("rm")) {
  if (!c || w.stuck?.includes(c.name) || (c.running && a[1] !== "-f")) code = 1;
  else w.containers = w.containers.filter((x) => x !== c);
}
else if (is("image", "inspect")) code = w.images.includes(last) ? 0 : 1;
else if (is("ps", "-aq")) { if (w.noPs) code = 1; else out = w.containers.filter((x) => "ancestor=" + x.image === last).map((x) => "id-" + x.name + "\\n").join(""); }
else if (is("image", "rm")) { if (w.imageStuck) code = 1; else w.images = w.images.filter((x) => x !== last); }
else { code = 97; w.did.push("NOT EXPECTED: " + a.join(" ")); }
fs.writeFileSync(at, JSON.stringify(w));
process.stdout.write(out); if (code) process.stderr.write("Error: no\\n");
process.exit(code);
`);
fs.mkdirSync(path.join(TMP, "bin"));
fs.writeFileSync(path.join(TMP, "bin", "docker"), `#!/usr/bin/env bash\nexec node "$FAKE_DOCKER_JS" "$@"\n`, { mode: 0o755 });

const exists = (cmd, args) => spawnSync(cmd, args, { windowsHide: true, encoding: "utf8" }).status === 0;
function gitBash() {
  if (process.platform !== "win32") return "bash";
  const git = spawnSync("where", ["git"], { encoding: "utf8", windowsHide: true }).stdout?.split(/\r?\n/)[0];
  const tries = [git && path.join(path.dirname(path.dirname(git)), "bin", "bash.exe"), path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe")];
  return tries.find((t) => t && fs.existsSync(t)) ?? null; // Git's, never WSL's
}
const bash = gitBash();
const slash = (p) => p.replace(/\\/g, "/");

/** A folder with this .env, and what a shell does in it. */
function shell(kind) {
  let n = 0;
  return {
    in(env, world, { bash: sh, ps }) {
      const dir = path.join(TMP, `${kind}-${n++}`);
      fs.mkdirSync(path.join(dir, "data", "home", "ha"), { recursive: true });
      fs.writeFileSync(path.join(dir, "data", "home", "ha", "secrets.yaml"), "keep me");
      fs.writeFileSync(path.join(dir, ".env"), env);
      const state = path.join(dir, "docker.json");
      fs.writeFileSync(state, JSON.stringify({ containers: [], images: [], did: [], ...world }));
      const e = { ...process.env, FAKE_DOCKER: state, FAKE_DOCKER_JS: path.join(TMP, "docker.mjs"), MSYS_NO_PATHCONV: "1" };
      const run = () => {
        const r = kind === "bash"
          ? spawnSync(bash, ["-c", `set -euo pipefail; PATH="$(cygpath -u '${slash(path.join(TMP, "bin"))}' 2>/dev/null || echo '${slash(path.join(TMP, "bin"))}'):$PATH"
green() { printf '%s\\n' "$*"; }; yellow() { printf '%s\\n' "$*"; }; red() { printf '%s\\n' "$*"; }
source '${slash(path.join(ROOT, "scripts", "old-home.sh"))}'
${sh}
echo "END"`], { cwd: dir, env: e, encoding: "utf8", windowsHide: true })
          : spawnSync(kind, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", `$ErrorActionPreference = 'Stop'
function docker { & node $env:FAKE_DOCKER_JS @args }
. '${path.join(ROOT, "scripts", "old-home.ps1")}'
$envPath = Join-Path $PWD '.env'
${ps}
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Write-Host 'END'`], { cwd: dir, env: e, encoding: "utf8", windowsHide: true });
        assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
        assert.match(r.stdout, /END/);
        const now = JSON.parse(fs.readFileSync(state, "utf8"));
        assert.ok(!now.did.some((d) => d.startsWith("NOT EXPECTED")), now.did.join("\n"));
        assert.equal(fs.readFileSync(path.join(dir, "data", "home", "ha", "secrets.yaml"), "utf8"), "keep me");
        return { ...now, out: r.stdout, env: fs.readFileSync(path.join(dir, ".env"), "utf8"), left: now.containers.map((c) => c.name).sort() };
      };
      return { run, state };
    },
  };
}
const TAKE_OUT = {
  bash: "old_home_out_of_env\nold_home_remove",
  ps: "$t = [System.IO.File]::ReadAllText($envPath); $now = Remove-OldHomeFromEnv $t; if ($now -cne $t) { [System.IO.File]::WriteAllText($envPath, $now) }; Remove-OldHome",
};
const box = (name, image, project = "promptly", running = true) => ({ name, image, running, labels: project === null ? {} : { "com.docker.compose.project": project } });
const OURS = [box("Promptly-Home", HA), box("Promptly-HomeConnector", BOX), box("Promptly-HomeMusic", MA)];

const shells = [
  ...(bash ? ["bash"] : []),
  ...(exists("pwsh", ["-NoProfile", "-Command", "exit 0"]) ? ["pwsh"] : []),
  ...(process.platform === "win32" && exists("powershell", ["-NoProfile", "-Command", "exit 0"]) ? ["powershell"] : []),
];
for (const kind of shells) {
  describe(kind, () => {
    const sh = shell(kind);
    test("takes ours out and leaves everything else as it was", () => {
      const others = [
        box("Promptly-Backend", "promptly-backend:local"),
        box("Promptly-HomeAssistant", "x:1"), box("Promptly-Home-Old", "x:1"), box("My-Promptly-Home", "x:1"),
        box("homeassistant", "ghcr.io/home-assistant/home-assistant:stable", null),
      ];
      const env = "SECRET_KEY=abc=,home,\r\nCOMPOSE_PROFILES=search,maps,home,calls\r\nHOME_HA_PORT=8124\r\n# COMPOSE_PROFILES=home\r\n";
      const it = sh.in(env, { containers: [...OURS, ...others], images: [HA, MA, BOX, "postgres:16"] }, TAKE_OUT);
      const r = it.run();
      assert.deepEqual(r.left, others.map((c) => c.name).sort());
      assert.deepEqual(r.images, ["postgres:16"]);
      const lines = r.env.split(/\r?\n/);
      assert.deepEqual(lines, ["SECRET_KEY=abc=,home,", "COMPOSE_PROFILES=search,maps,calls", "HOME_HA_PORT=8124", "# COMPOSE_PROFILES=home", ""]);
      assert.equal((r.out.match(/data.home is no longer used/g) ?? []).length, 1);
      // Asked to stop before it's taken away, and never a volume with it.
      assert.ok(r.did.indexOf("stop Promptly-Home") < r.did.indexOf("rm Promptly-Home") && r.did.includes("stop Promptly-Home"));
      assert.ok(!r.did.some((d) => /(^| )(-v|--volumes|prune|volume|down)( |$)/.test(d)));
      // Again: nothing to do, nothing said, nothing changed.
      const again = it.run();
      assert.equal(again.env, r.env);
      assert.deepEqual(again.left, r.left);
      assert.doesNotMatch(again.out, /Removed|gone|no longer/);
    });
    test("the ones on Docker Desktop too", () => {
      const r = sh.in("COMPOSE_PROFILES=home-desktop,calls-desktop\n", {
        containers: [box("Promptly-Home-Desktop", HA), box("Promptly-HomeConnector-Desktop", BOX), box("Promptly-HomeMusic-Desktop", MA, "promptly", false)], images: [HA, MA, BOX],
      }, TAKE_OUT).run();
      assert.deepEqual([r.left, r.images, r.env], [[], [], "COMPOSE_PROFILES=calls-desktop\n"]);
    });
    test("somebody else's container by the very same name is theirs", () => {
      const theirs = [box("Promptly-Home", HA, "smarthome"), box("Promptly-HomeMusic", MA, null)];
      const r = sh.in("COMPOSE_PROFILES=search\n", { containers: theirs, images: [HA, MA] }, TAKE_OUT).run();
      assert.deepEqual(r.left, ["Promptly-Home", "Promptly-HomeMusic"]);
      assert.deepEqual(r.images, [HA, MA]);
      assert.ok(r.containers.every((c) => c.running));
      assert.doesNotMatch(r.out, /Removed|gone|no longer/);
    });
    test("their own Home Assistant from the same image keeps it, stopped or running", () => {
      for (const running of [true, false]) {
        const r = sh.in("COMPOSE_PROFILES=home\n", { containers: [...OURS, box("homeassistant", HA, "smarthome", running)], images: [HA, MA, BOX] }, TAKE_OUT).run();
        assert.deepEqual([r.left, r.images, r.env], [["homeassistant"], [HA], "COMPOSE_PROFILES=\n"]);
      }
    });
    test("an image nobody of ours used isn't touched, and one that won't go is no failure", () => {
      const never = sh.in("COMPOSE_PROFILES=search\n", { images: [HA] }, TAKE_OUT).run();
      assert.deepEqual(never.images, [HA]);
      const stuck = sh.in("COMPOSE_PROFILES=home\n", { containers: OURS, images: [HA], imageStuck: true, stuck: ["Promptly-HomeMusic"] }, TAKE_OUT).run();
      assert.deepEqual([stuck.left, stuck.images], [["Promptly-HomeMusic"], [HA]]);
      assert.match(stuck.out, /docker rm -f Promptly-HomeMusic/);
      const blind = sh.in("COMPOSE_PROFILES=home\n", { containers: [], images: [HA], noPs: true }, TAKE_OUT).run();
      assert.deepEqual(blind.images, [HA]);
    });
    test("when it can't tell whose they are, it leaves them", () => {
      const r = sh.in("COMPOSE_PROFILES=search\n", { containers: OURS, images: [HA], noCompose: true }, TAKE_OUT).run();
      assert.equal(r.left.length, 3);
    });
    test("only that word leaves COMPOSE_PROFILES", () => {
      for (const [was, is] of [
        ["search,home", "search"], ["home", ""], ["home,search", "search"], ["home,home-desktop", ""], ["a,home,home-desktop,b", "a,b"], ['"search,home"', '"search"'], ["'home,search'", "'search'"], ['"home"', '""'],
        ["search,homelab,my-home,home2,at-home-desktop,home-desktop-x", "search,homelab,my-home,home2,at-home-desktop,home-desktop-x"], ["", ""], ["search,home # mine", "search # mine"],
      ]) {
        const r = sh.in(`A=1\nCOMPOSE_PROFILES=${was}\nB=2`, {}, TAKE_OUT).run();
        assert.equal(r.env, `A=1\nCOMPOSE_PROFILES=${is}\nB=2`, was);
      }
    });
    test("undoing the update puts its part back, only if it was there", () => {
      const back = (now, before) => sh.in(`COMPOSE_PROFILES=${now}\nB=2\n`, {}, {
        bash: `printf 'COMPOSE_PROFILES=${before}\\n' > copy.env; old_home_back copy.env`,
        ps: `$t = [System.IO.File]::ReadAllText($envPath); $t = Restore-OldHomeToEnv $t "COMPOSE_PROFILES=${before}\`n"; [System.IO.File]::WriteAllText($envPath, $t)`,
      }).run().env;
      assert.equal(back("search,maps", "search,home,maps"), "COMPOSE_PROFILES=search,maps,home\nB=2\n");
      assert.equal(back("", "home-desktop"), "COMPOSE_PROFILES=home-desktop\nB=2\n");
      assert.equal(back("search", "search"), "COMPOSE_PROFILES=search\nB=2\n");
      assert.equal(back("search,home", "home"), "COMPOSE_PROFILES=search,home\nB=2\n");
    });
  });
}

// ------------------------------------------------- where the scripts use it
test("the updater takes it out only once the new version is built, in the new script", () => {
  for (const [f, resume, build, out, up] of [
    ["update.sh", "continuing with the new update script", "if ! docker compose build --pull", "\nold_home_remove\n", "\ndocker compose up -d --remove-orphans\n"],
    ["update.ps1", "continuing with the new update script", "docker compose build --pull", "\nRemove-OldHome\n", "\ndocker compose up -d --remove-orphans\n"],
  ]) {
    const s = read(f);
    const at = [resume, build, out, up].map((x) => s.indexOf(x));
    assert.ok(at.every((x) => x > 0), `${f}: ${at}`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, f);
    assert.match(s, /old-home\.(sh|ps1)/);
    // The running copy hands over whenever the script itself changed.
    assert.ok(/git diff --quiet .*update\.(sh|ps1)/.test(s), f);
  }
});
test("nothing in the scripts deletes a data folder or reads an old Home setting", () => {
  for (const f of ["install.sh", "install.ps1", "update.sh", "update.ps1", "scripts/old-home.sh", "scripts/old-home.ps1"]) {
    const s = read(f);
    assert.doesNotMatch(s, /(rm -r|rm -fr|rmdir|Remove-Item)[^\n]*data[\\/]/i, f);
    assert.doesNotMatch(s, /HOME_(BOX|HA|OPEN|MUSIC)/, f);
  }
  for (const f of ["docker-compose.yml", ".env.example", "README.md"]) assert.ok(!/HOME_(BOX|HA|OPEN|MUSIC)|with-home|home-connector/.test(read(f)), f);
});
test("the old install options say they do nothing, and change nothing", { skip: !bash }, () => {
  const s = read("install.sh");
  const part = s.slice(s.indexOf("# ---------- argument parsing"), s.indexOf("# ---------- 1. prerequisite"));
  const run = (...args) => spawnSync(bash, ["-c", `set -euo pipefail; yellow() { echo "$*"; }; red() { echo "$*"; }; ROOT_DIR=.; SELF=x\n${part}\necho "given=$PROFILE_FLAGS_GIVEN maps=$NO_MAPS"`, "x", ...args], { encoding: "utf8", windowsHide: true });
  for (const flag of ["--with-home", "--no-home"]) {
    const r = run(flag);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`${flag} does nothing any more`));
    assert.match(r.stdout, /given=false maps=false/);
  }
  assert.match(run("--with-home", "--no-maps").stdout, /given=true maps=true/);
  assert.equal(run("--nonsense").status, 1);
  const ps = read("install.ps1");
  assert.match(ps, /\[switch\]\$WithHome/);
  assert.match(ps, /does nothing any more/);
  assert.doesNotMatch(ps.match(/\$ProfileFlagsGiven = .*/)[0], /Home/);
  for (const [f, take, up] of [["install.sh", "\nold_home_remove\n", "docker compose up -d"], ["install.ps1", "\nRemove-OldHome\n", "\ndocker compose up -d"]]) {
    const t = read(f);
    assert.ok(t.indexOf(take) > 0 && t.indexOf(take) < t.indexOf(up, t.indexOf(take)) && t.indexOf(take) > t.indexOf("docker compose build"), f);
  }
});
