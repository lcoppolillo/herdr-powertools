import assert from "node:assert/strict";
import test from "node:test";
import { FORMAT, LIST, parse, ports, grouped, matching, imageLabel, isStopped, health, lifecycle, logsTab, shellTab, openArgs, explain, address } from "./data.js";

const ID = (n) => String(n).padStart(64, "0");
// One line of `docker ps` as FORMAT asks for it.
const line = (id, name, more = {}) => JSON.stringify({ id: ID(id), name, image: "redis:7", state: "running", status: "Up 3 minutes", ports: "", stack: "", folder: "", service: "", tc: "", session: "", ...more });
const read = (...lines) => parse(lines.join("\n"));
const names = (groups) => groups.map((g) => [g.id, g.items.map((c) => c.name)]);

test("asks Docker for each label by itself, since `Labels` joins them with commas", () => {
  assert.deepEqual(LIST, ["ps", "-a", "--no-trunc", "--format", FORMAT]);
  assert.doesNotMatch(FORMAT, /\.Labels/);
  const [c] = read(line(1, "db", { stack: "shop", folder: "/home/me/a,b=c/shop" }));
  assert.equal(c.folder, "/home/me/a,b=c/shop");
});

test("drops what is no container: warnings, half lines and ids or names Docker never gives", () => {
  assert.deepEqual(read("WARNING: old client", '{"id":"', line(1, "ok"), JSON.stringify({ id: "--all", name: "x" }), line(2, "-v"), "").map((c) => c.name), ["ok"]);
});

test("a container with several names goes by its own, not by a link's", () => {
  assert.equal(read(line(1, "web/db,db"))[0].name, "db");
});

test("seconds do not count: an unchanged list reads the same", () => {
  const status = (s) => read(line(1, "a", { status: s }))[0].status;
  assert.equal(status("Up 7 seconds (healthy)"), status("Up 12 seconds (healthy)"));
  assert.equal(status("Up Less than a second"), "Up less than a minute");
  assert.equal(status("Exited (137) 2 hours ago"), "Exited (137) 2 hours ago");
});

test("published ports, once for IPv4 and IPv6, ranges spread out, unpublished ones apart", () => {
  assert.deepEqual(ports("0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 6379/tcp"), [{ host: "localhost", port: 5432, to: 5432, proto: "tcp" }, { port: null, to: 6379, proto: "tcp" }]);
  assert.deepEqual(ports("127.0.0.1:7000-7001->80-81/tcp").map((p) => [p.port, p.to]), [[7000, 80], [7001, 81]]);
  assert.deepEqual(ports("192.168.1.5:53->53/udp"), [{ host: "192.168.1.5", port: 53, to: 53, proto: "udp" }]);
  assert.deepEqual(ports("[::1]:80->80/tcp")[0].host, "[::1]");
  assert.deepEqual(ports(""), []);
});

test("only published TCP ports have an address to open", () => {
  const [web, udp, inner] = ports("0.0.0.0:8080->80/tcp, 0.0.0.0:53->53/udp, 9000/tcp");
  assert.equal(address(web), "http://localhost:8080");
  assert.equal(address(udp), null);
  assert.equal(address(inner), null);
});

test("groups: the open project's stack, the other stacks, loose ones, Testcontainers", () => {
  const list = read(
    line(1, "z-loose"), line(2, "a-loose"),
    line(3, "alpha-db", { stack: "alpha", folder: "/w/alpha" }), line(4, "shop-web", { stack: "shop", folder: "/w/shop" }),
    line(5, "shop-db", { stack: "shop", folder: "/w/shop" }), line(6, "tc", { tc: "true" }), line(7, "tc-old", { session: "abc" }),
    line(8, "tc-compose", { tc: "true", stack: "shop", folder: "/w/shop" }));
  assert.deepEqual(names(grouped(list, "/w/shop/src")), [
    ["stack:shop", ["shop-db", "shop-web"]], ["stack:alpha", ["alpha-db"]], ["loose", ["a-loose", "z-loose"]], ["testcontainers", ["tc", "tc-compose", "tc-old"]]]);
});

test("a stack is the project's from below its folder or above it, and not from a folder that only starts the same", () => {
  const list = read(line(1, "a", { stack: "alpha", folder: "/w/alpha" }), line(2, "b", { stack: "shop", folder: "/w/shop/deploy" }));
  assert.equal(grouped(list, "/w/shop")[0].id, "stack:shop");
  assert.equal(grouped(list, "/w/sho")[0].id, "stack:alpha");
  assert.equal(grouped(list, null)[0].id, "stack:alpha");
  // The nearest one wins: from the home folder every stack is below.
  assert.equal(grouped(read(line(1, "a", { stack: "outer", folder: "/w" }), line(2, "b", { stack: "inner", folder: "/w/shop" })), "/w/shop/src")[0].id, "stack:inner");
});

test("one stack started from two worktrees is one group, and the project's from either", () => {
  const list = read(line(1, "a", { stack: "alpha", folder: "/w/alpha" }), line(2, "shop-db", { stack: "shop", folder: "/w/shop" }), line(3, "shop-web", { stack: "shop", folder: "/w/shop-fix" }));
  for (const at of ["/w/shop", "/w/shop-fix"]) assert.deepEqual(names(grouped(list, at))[0], ["stack:shop", ["shop-db", "shop-web"]]);
});

test("the order does not depend on Docker's", () => {
  const lines = [line(1, "b"), line(2, "a", { state: "exited" }), line(3, "x", { stack: "s" })];
  assert.deepEqual(names(grouped(read(...lines), null)), names(grouped(read(...lines.toReversed()), null)));
});

test("the search takes every word in a name, an image, a stack or a port", () => {
  const list = read(line(1, "shop-db", { image: "postgres:16", stack: "shop", ports: "0.0.0.0:5433->5432/tcp" }), line(2, "cache"), line(3, "t", { tc: "true" }));
  const found = (text) => matching(list, text).map((c) => c.name);
  assert.deepEqual(found("SHOP postgres"), ["shop-db"]);
  assert.deepEqual(found("5433"), ["shop-db"]);
  assert.deepEqual(found("redis"), ["cache", "t"]);
  assert.deepEqual(found("testcontainers"), ["t"]);
  assert.deepEqual(found("  "), ["shop-db", "cache", "t"]);
  assert.deepEqual(found("nothing"), []);
});

test("an image's short name", () => {
  assert.equal(imageLabel("registry.example.com:5000/team/api:1.2"), "api:1.2");
  assert.equal(imageLabel("redis@sha256:" + "a".repeat(64)), "redis");
  assert.equal(imageLabel("sha256:" + "b".repeat(64)), "bbbbbbbbbbbb");
});

test("states: what counts as stopped, and health from the status", () => {
  for (const state of ["exited", "created", "dead"]) assert.ok(isStopped({ state }));
  for (const state of ["running", "paused", "restarting", "removing"]) assert.ok(!isStopped({ state }));
  assert.equal(health({ status: "Up 1 hour (unhealthy)" }), "unhealthy");
  assert.equal(health({ status: "Up 1 hour (health: starting)" }), "starting");
  assert.equal(health({ status: "Up 1 hour" }), null);
});

test("the lifecycle runs on the id, and Remove neither forces nor takes volumes", () => {
  assert.deepEqual(lifecycle("stop", ID(1)), ["stop", ID(1)]);
  assert.deepEqual(lifecycle("remove", ID(1)), ["rm", ID(1)]);
  assert.throws(() => lifecycle("kill", ID(1)));
});

test("a terminal's script never holds the container's name", () => {
  for (const tab of [logsTab("shop-db", false), shellTab("shop-db", false)]) {
    assert.deepEqual([tab.argv[0], tab.argv[1], tab.argv.at(-1)], ["sh", "-c", "shop-db"]);
    assert.doesNotMatch(tab.argv[2], /shop-db/);
  }
  assert.equal(logsTab("shop-db", false).name, "logs shop-db");
  assert.equal(shellTab("shop-db", false).name, "sh shop-db");
});

test("a terminal is started by the core with its space and a new tab, by the machine's own ids", () => {
  const args = openArgs({ argv: ["sh", "-c", "x"] }, { space: "nas/sp1", tab: "tb2", on: "nas", cwd: "/w" }), at = args.indexOf("--");
  assert.deepEqual(args.slice(at + 1), ["sh", "-c", "x"]);
  assert.deepEqual(args.slice(args.indexOf("--on"), at), ["--on", "nas", "--cwd", "/w", "--label", "herdr.space=sp1", "--label", "herdr.tab=tb2"]);
  assert.ok(!openArgs({ argv: [] }, { space: "sp1", tab: "tb2", on: null, cwd: null }).includes("--on"));
});

test("on Windows, which has no sh, Docker runs by itself", () => {
  assert.deepEqual(logsTab("db", true).argv, ["docker", "logs", "-f", "--tail", "300", "db"]);
  assert.deepEqual(shellTab("db", true).argv, ["docker", "exec", "-it", "db", "sh"]);
});

test("the usual failures in words, any other as Docker said it", () => {
  assert.match(explain("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"), /^Docker isn't running/);
  assert.match(explain("docker: No such file or directory (os error 2)"), /^Docker isn't installed/);
  assert.match(explain("permission denied while trying to connect to the Docker daemon socket"), /^Docker refused/);
  assert.equal(explain("Error response from daemon: port is already allocated\n"), "port is already allocated");
  // A container's own missing file is not Docker missing.
  assert.match(explain('Error response from daemon: exec: "x": stat x: no such file or directory'), /^exec: "x"/);
});
