import assert from "node:assert/strict";
import test from "node:test";
import { app, open, box, id, tree, settle, stored, menu } from "../../../../docs/tests/containers-host.mjs";

const shows = (texts, name) => texts.some((x) => x === name);
const said = () => app.commands.filter(([what]) => what === "notify").map(([, spec]) => spec.body);
const tabs = () => app.commands.filter(([what]) => what.startsWith("tab."));

test("out of sight it reads nothing, and reads at once when it shows", async () => {
  for (const away of [{ layout: tree({ hidden: true }) }, { layout: tree({ active: "files" }) }, { active: false }, { visible: false }, { shared: { "powertools.features": { containers: false } } }]) {
    const p = await open({ boxes: [box(1, "db")], ...away });
    await p.tick();
    await p.draw();
    assert.deepEqual(p.ran(), [], JSON.stringify(Object.keys(away)));
  }
  const p = await open({ active: false, boxes: [box(1, "db")] });
  app.active = true;
  await p.draw();
  assert.deepEqual(p.ran(), ["docker ps"]);
  assert.ok(shows(await p.draw(), "db"));
});

test("the same answer draws nothing again", async () => {
  const p = await open({ boxes: [box(1, "db", { status: "Up 5 seconds" })] });
  await p.draw();
  app.draws = 0;
  app.boxes = [box(1, "db", { status: "Up 10 seconds" })];
  await p.tick();
  assert.equal(app.draws, 0);
  app.boxes = [box(1, "db", { state: "exited", status: "Exited (0) 1 second ago" })];
  await p.tick();
  assert.equal(app.draws, 1);
});

test("a read that failed keeps the list, under what went wrong, until the next one", async () => {
  const p = await open({ boxes: [box(1, "db")] });
  app.fail = () => "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.";
  await p.tick();
  let texts = await p.draw();
  assert.ok(shows(texts, "db") && texts.some((x) => x.startsWith("Docker isn't running")));
  app.fail = () => null;
  await p.tick();
  texts = await p.draw();
  assert.ok(!texts.some((x) => x.startsWith("Docker isn't running")));
});

test("without Docker it says so in the place of the list", async () => {
  const p = await open({ fail: () => new Error("couldn't start docker: No such file or directory (os error 2)") });
  assert.ok((await p.draw()).some((x) => x.startsWith("Docker isn't installed")));
});

test("a slow read never replaces a later one", async () => {
  const p = await open({ boxes: [box(1, "old")] });
  let go;
  app.hold = new Promise((r) => { go = r; });
  await p.tick();                       // reads "old", and waits
  app.hold = null; app.boxes = [box(2, "new")];
  p.panel.refresh(p.cx);
  await settle();
  go();
  await settle();
  const texts = await p.draw();
  assert.ok(shows(texts, "new") && !shows(texts, "old"));
});

test("Testcontainers start folded, a fold is kept, and a search opens every group", async () => {
  const boxes = [box(1, "db", { stack: "shop", folder: "/w/shop" }), box(2, "ryuk", { tc: "true" })];
  const p = await open({ boxes });
  let texts = await p.draw();
  assert.ok(shows(texts, "db") && !shows(texts, "ryuk"));
  p.panel.toggle("testcontainers", p.cx); p.panel.toggle("stack:shop", p.cx);
  texts = await p.draw();
  assert.ok(!shows(texts, "db") && shows(texts, "ryuk"));
  assert.deepEqual(JSON.parse(stored.getItem("turned")), ["testcontainers", "stack:shop"]);
  p.panel.query.set_value("d");
  assert.ok(shows(await p.draw(), "db"));
});

test("the keyboard and an unfolded card stay on their container while others come and go", async () => {
  const p = await open({ boxes: [box(2, "m"), box(3, "z")] });
  p.panel.handle.focus();
  p.key("end"); p.key("enter");
  app.boxes = [box(1, "a"), box(2, "m"), box(3, "z")];
  await p.tick();
  const rows = p.panel.rows();
  assert.equal(rows[p.panel.at(rows)].c.name, "z");
  assert.deepEqual([...p.panel.expanded], [id(3)]);
  app.boxes = [box(1, "a")];
  await p.tick();
  assert.equal(p.panel.expanded.size, 0);
  assert.equal(p.panel.at(p.panel.rows()), 0);   // its group's heading
});

test("each action runs on the id, one at a time for a container, and is followed by a read", async () => {
  const p = await open({ boxes: [box(1, "db"), box(2, "web")] });
  p.ran();
  let go;
  app.hold = new Promise((r) => { go = r; });
  await p.ask(1, "stop"); await p.ask(1, "restart"); await p.ask(2, "restart");
  assert.deepEqual(p.ran(), [`docker stop ${id(1)}`, `docker restart ${id(2)}`]);
  assert.ok(shows(await p.draw(), "stopping"));
  app.hold = null; go();
  await settle();
  assert.deepEqual(p.ran(), ["docker ps", "docker ps"]);
  assert.ok(!shows(await p.draw(), "stopping"));
});

test("what Docker answers to a failed action stays at the container until the next one", async () => {
  const p = await open({ boxes: [box(1, "db", { state: "exited" })], fail: (args) => (args[0] === "start" ? "Error response from daemon: port is already allocated" : null) });
  await p.ask(1, "start");
  assert.ok(shows(await p.draw(), "port is already allocated"));
  app.fail = () => null;
  await p.ask(1, "start");
  assert.ok(!shows(await p.draw(), "port is already allocated"));
});

test("Remove asks first, and only its yes removes: without force and without volumes", async () => {
  const p = await open({ boxes: [box(1, "db", { state: "exited", stack: "shop" })] });
  p.ran();
  await p.ask(1, "remove");
  assert.deepEqual(p.ran(), []);
  const [, dialog] = app.commands.find(([what]) => what === "overlay");
  assert.deepEqual([dialog.kind, dialog.props.remove.label, dialog.props.remove.origin], ["dialog", "db", "It is a container of the stack shop."]);
  await p.ask(1, "removed");
  assert.equal(p.ran()[0], `docker rm ${id(1)}`);
});

test("a container that runs again, or is gone, while the question or the menu was open: nothing is done", async () => {
  const p = await open({ boxes: [box(1, "db", { state: "exited" })] });
  app.boxes = [box(1, "db")];
  await p.tick(); p.ran();
  await p.ask(1, "removed");
  app.boxes = [];
  await p.tick(); p.ran();
  await p.ask(1, "stop");
  assert.deepEqual(p.ran(), []);
  assert.deepEqual(said(), ["That container runs again. Stop it first.", "That container is gone."]);
});

test("a menu opened on one machine does nothing on another", async () => {
  const p = await open({ boxes: [box(1, "db")] });
  app.machine = "nas";
  await p.draw(); p.ran();
  await p.ask(1, "stop", null);
  assert.deepEqual(p.ran().filter((x) => x.includes("stop")), []);
});

test("another machine's containers are read there, and its ports are not offered to this browser", async () => {
  const p = await open({ machine: "nas", boxes: [box(1, "web", { ports: "0.0.0.0:8080->80/tcp" })] });
  assert.deepEqual(p.ran(), ["docker ps @nas"]);
  p.panel.menu({ id: "loose" }, p.panel.list()[0]);
  assert.deepEqual(app.commands.at(-1)[1].props.menu.ports, []);
  app.machine = null;
  await p.draw(); await p.draw();
  p.panel.menu({ id: "loose" }, p.panel.list()[0]);
  assert.deepEqual(app.commands.at(-1)[1].props.menu.ports, ["http://localhost:8080"]);
});

test("Logs and Shell open a tab, or go to the one that is there", async () => {
  const p = await open({ boxes: [box(1, "db")] });
  await p.ask(1, "logs");
  const [made] = app.tabs;
  assert.deepEqual(tabs(), [["tab.rename", { id: made.id, name: "logs db" }], ["tab.select", { id: made.id }]]);
  await p.ask(1, "shell");
  assert.equal(tabs()[2][1].name, "sh db");
  app.tabs = [{ id: "t9", name: "logs db" }]; app.commands = [];
  await p.ask(1, "logs");
  assert.deepEqual(tabs(), [["tab.select", { id: "t9" }]]);
});

test("a second click while the tab opens opens no other, and a failure is said", async () => {
  const p = await open({ boxes: [box(1, "db")] });
  p.panel.terminal(p.panel.list()[0], "logs", p.cx); p.panel.terminal(p.panel.list()[0], "logs", p.cx);
  await settle();
  assert.equal(app.commands.filter(([what]) => what === "hc").length, 1);
  app.tabs = []; app.hcFails = "machine is offline";
  await p.ask(1, "logs");
  assert.deepEqual(said(), ["Couldn't open the terminal: machine is offline"]);
});

test("the menu has what the state allows, and Remove last", () => {
  const labels = (state) => menu.rows({ id: id(1), state, name: "db", label: "db", ports: ["http://localhost:80"] }).map((r) => r.label).filter(Boolean);
  assert.deepEqual(labels("running"), ["Logs", "Shell", "Stop", "Restart", "Open localhost:80", "Copy name", "Copy ID"]);
  assert.deepEqual(labels("exited"), ["Logs", "Start", "Open localhost:80", "Copy name", "Copy ID", "Remove…"]);
  assert.deepEqual(labels("paused"), ["Logs", "Stop", "Restart", "Open localhost:80", "Copy name", "Copy ID"]);
});

test("while names are hidden no name, image, stack or answer of Docker is drawn", async () => {
  const p = await open({ shared: { "names.hidden": true }, boxes: [box(1, "secretdb", { image: "secretreg/secretimg:1", stack: "secretstack", service: "secretsvc", state: "exited" })],
    fail: (args) => (args[0] === "start" ? "Error response from daemon: secretdb is broken" : null) });
  await p.ask(1, "start");
  p.panel.expand(id(1), p.cx);
  const texts = await p.draw();
  await p.ask(1, "remove");
  p.panel.menu({ id: "loose" }, p.panel.list()[0]);
  const [dialog, popup] = app.commands.filter(([what]) => what === "overlay").map(([, spec]) => spec.props);
  assert.doesNotMatch([...texts, dialog.remove.label, dialog.remove.origin, popup.menu.label].join("\n"), /secret/i);
});
