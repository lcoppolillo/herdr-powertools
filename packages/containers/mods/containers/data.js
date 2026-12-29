// What the Containers panel knows of Docker: the command that lists the containers and what its
// answer means, how they are grouped and searched, and the arguments of each action. It touches
// nothing of the app and runs under `node` (data.test.mjs).

// One JSON object a line. Each label is asked for by itself: `.Labels` joins them all with commas,
// and a folder's name may have one.
const FIELDS = {
  id: ".ID", name: ".Names", image: ".Image", state: ".State", status: ".Status", ports: ".Ports",
  stack: '(.Label "com.docker.compose.project")', folder: '(.Label "com.docker.compose.project.working_dir")', service: '(.Label "com.docker.compose.service")',
  tc: '(.Label "org.testcontainers")', session: '(.Label "org.testcontainers.sessionId")',
};
export const FORMAT = `{${Object.entries(FIELDS).map(([key, from]) => `"${key}":{{json ${from}}}`).join(",")}}`;
export const LIST = ["ps", "-a", "--no-trunc", "--format", FORMAT];

// What Docker allows. Anything else never reaches a command line, where "-v" would be an option.
const ID = /^[0-9a-f]{12,64}$/, NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

const STOPPED = new Set(["exited", "created", "dead"]);
export const isStopped = (c) => STOPPED.has(c.state);

// "unhealthy", "starting" or "healthy", for a container with a health check.
export const health = (c) => /\((?:health: )?(unhealthy|starting|healthy)\)/.exec(c.status)?.[1] ?? null;

// The containers of an answer of `docker ps`. Lines that are none, such as a warning, are left out.
export function parse(text) {
  const out = [];
  for (const line of text.split("\n")) {
    let c;
    try { c = JSON.parse(line); } catch { continue; }
    // Another container's old-style link adds names such as "web/db".
    const name = String(c?.name ?? "").split(",").find((n) => !n.includes("/")) ?? "";
    if (!ID.test(c?.id) || !NAME.test(name)) continue;
    out.push({
      id: c.id, name, image: c.image ?? "", state: c.state ?? "", ports: ports(c.ports ?? ""),
      // Seconds would make every read a new list, and the window draws again for each.
      status: String(c.status ?? "").replace(/less than a second|\d+ seconds?/i, "less than a minute"),
      stack: c.stack || null, folder: c.folder || null, service: c.service || null, testcontainers: Boolean(c.tc || c.session),
    });
  }
  return out;
}

const RANGE = 32; // the most ports of one range that are listed

// "0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 6379/tcp" → [{ host, port, to, proto }], `port` null
// for one that is not published. A port on every address is on localhost, and is listed once.
export function ports(text) {
  const out = [], seen = new Set();
  for (const part of text.split(",")) {
    const m = /^\s*(?:(.*):(\d+)(?:-(\d+))?->)?(\d+)(?:-\d+)?\/(\w+)\s*$/.exec(part);
    if (!m) continue;
    const [, address, from, until, to, proto] = m;
    const host = !from || ["0.0.0.0", "[::]", "::", "", "127.0.0.1"].includes(address) ? "localhost" : address;
    for (let k = 0; k <= Math.min(until ? until - from : 0, RANGE - 1); k++) {
      const p = from ? { host, port: Number(from) + k, to: Number(to) + k, proto } : { port: null, to: Number(to), proto };
      const key = JSON.stringify(p);
      if (!seen.has(key)) { seen.add(key); out.push(p); }
    }
  }
  return out;
}

export const address = (p) => (p.port !== null && p.proto === "tcp" ? `http://${p.host}:${p.port}` : null);

// An image without its registry, its owner and its digest.
export function imageLabel(image) {
  const bare = /^sha256:([0-9a-f]{12})/.exec(image);
  return bare ? bare[1] : image.split("@")[0].split("/").at(-1);
}

const inside = (path, folder) => path === folder || path.startsWith(folder.replace(/[/\\]+$/, "") + (folder.includes("\\") ? "\\" : "/"));

// How near a stack's folder is to the one being worked in: Infinity when neither is in the other.
function distance(folder, cwd) {
  if (!folder || !cwd) return Infinity;
  return inside(cwd, folder) || inside(folder, cwd) ? Math.abs(cwd.length - folder.length) : Infinity;
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// The groups, top to bottom: the Compose stacks, first the one of the project in `cwd`, then the
// containers of no stack, then Testcontainers'. The order never depends on Docker's, which puts the
// one made last first. A stack is its project's name, as it is for Compose: started from two
// worktrees it is still one.
export function grouped(list, cwd) {
  const stacks = new Map(), loose = [], tests = [];
  for (const c of [...list].sort(byName)) {
    if (c.testcontainers) tests.push(c);
    else if (!c.stack) loose.push(c);
    else if (stacks.has(c.stack)) stacks.get(c.stack).push(c);
    else stacks.set(c.stack, [c]);
  }
  const out = [...stacks].map(([name, items]) => ({ id: `stack:${name}`, kind: "stack", name, items, near: Math.min(...items.map((c) => distance(c.folder, cwd))) }));
  out.sort((a, b) => (a.near === b.near ? byName(a, b) : a.near - b.near));
  if (loose.length) out.push({ id: "loose", kind: "loose", name: null, items: loose });
  if (tests.length) out.push({ id: "testcontainers", kind: "testcontainers", name: null, items: tests });
  return out;
}

// The containers with every word of the search in their name, image, stack, service or ports.
export function matching(list, text) {
  const wanted = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!wanted.length) return list;
  return list.filter((c) => {
    const all = [c.name, c.image, c.stack, c.service, c.testcontainers && "testcontainers", ...c.ports.flatMap((p) => [p.port, p.to])].filter(Boolean).join("\n").toLowerCase();
    return wanted.every((w) => all.includes(w));
  });
}

// `docker` arguments of an action on one container. They go by the id, which is never another
// container's: a name can be. Remove has no `-f`, so Docker itself refuses a container that runs
// again by then, and no `-v`, so its volumes stay.
const VERB = { start: "start", stop: "stop", restart: "restart", remove: "rm" };
export function lifecycle(op, id) {
  if (!VERB[op] || !ID.test(id)) throw new Error(`Not an action on a container: ${op}`);
  return [VERB[op], id];
}

// The terminals: a tab's name and what it runs. They go by the container's name, so that a tab goes
// on with the container Compose made anew. The name is an argument of the script, never a part of it.
//
// When the container stops, `docker logs -f` ends, and the tab would close with what it said last.
// So it waits, and Enter follows again: the panel goes to the tab that is there.
//
// Herdr's core starts them, whose PATH may lack where Docker is on a Mac.
const PATH = 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"; ';
const LOGS = `${PATH}while :; do docker logs -f --tail 300 "$1"; printf '\\n[container stopped: Enter follows again, Ctrl+C closes]\\n'; read -r _ || exit; done`;
// Looked for first, since a shell's own exit code can't be told from "there is no shell".
const SHELL = `${PATH}docker exec "$1" sh -c : && exec docker exec -it "$1" sh -c 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'
printf '\\n[no shell: the container is stopped, or its image has none. Enter closes]\\n'; read -r _`;
const script = (text, name) => ["sh", "-c", text, "sh", name];
export const logsTab = (name, windows) => ({ name: `logs ${name}`, argv: windows ? ["docker", "logs", "-f", "--tail", "300", name] : script(LOGS, name) });
export const shellTab = (name, windows) => ({ name: `sh ${name}`, argv: windows ? ["docker", "exec", "-it", name, "sh"] : script(SHELL, name) });

// `hc run` for such a terminal, in a tab of its own. Not `tab.new`: that one starts a program inside
// an interactive login shell, whose own questions come first ("Would you like to update?") and which
// stays when the program ends, a shell of the machine where the container's was.
// Herdr makes the tab when it sees a terminal with an id it does not know. In the labels the ids are
// the machine's own, without the "<machine>/" the app puts before them.
export function openArgs({ argv }, { space, tab, on, cwd }) {
  const own = (id) => (on && id.startsWith(`${on}/`) ? id.slice(on.length + 1) : id);
  return ["run", "--bg", "--json", "--no-parent", "--no-notify", ...(on ? ["--on", on] : []), ...(cwd ? ["--cwd", cwd] : []),
    "--label", `herdr.space=${own(space)}`, "--label", `herdr.tab=${tab}`, "--", ...argv];
}

// What a failed command says, for people.
export function explain(text) {
  const said = String(text ?? "").trim(), own = /^Error response from daemon: /i;
  if (!own.test(said)) {
    if (/cannot connect to the docker daemon|error during connect|docker daemon is not running/i.test(said)) return "Docker isn't running on this machine. Start it, then refresh.";
    if (/permission denied.*docker/i.test(said)) return "Docker refused: this user may not use it. Add the user to the docker group, then log in again.";
    if (/os error 2\b|no such file|not found|cannot find/i.test(said)) return "Docker isn't installed on this machine, or isn't in its PATH.";
  }
  return said.replace(own, "") || "Docker failed without saying why.";
}
