// Linear in Herdr: my assigned issues, or one issue, with a Start button that sends
// `/issue <ID>` to an orchestrator Hermes.
//
// Props pick the view:
// - none: every open issue assigned to me, in the default `linear` workspace
//   (the global page, also in the command palette as "Linear");
// - { workspace: "<slug>" }: the same, in that Linear workspace (an orchestrator tab);
// - { team: "DEV" }: only that team's issues (otherwise the header's team buttons pick one,
//   remembered per tab);
// - { issue: "DEV-1234" }: that one issue with its description (a worktree's issue tab);
// - { pick: "DEV-1234" }: the popup Start opens when it can't tell which Hermes to use.
//
// Data comes from the `linear` CLI (`linear api`), which is already logged in.
//
// An issue whose branch already has a space shows Go to instead of Start (and nothing in
// that space's own issue tab).
//
// Start sends `/issue <ID>` to a Hermes in this space (its "Orchestrator" tab first).
// With none here, it looks for an orchestrator whose space name matches the issue's
// Linear workspace ("freepress" for freepressai), since worktree spaces carry no Hermes.
// When that still isn't one Hermes, it asks.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { spaces, agents, panes, theme, exec, hc, run, props, notify, openOverlay, closeOverlay, checking, shared, setShared } from "herdr";

const POLL_MS = 60_000;
const OPEN = ["triage", "backlog", "unstarted", "started"];
const ORDER = { started: 0, unstarted: 1, backlog: 2, triage: 3 };

const STATE = "state { name type color position }";
const LIST = `query { organization { urlKey } viewer { assignedIssues(first: 250, orderBy: updatedAt,
  filter: { state: { type: { in: ${JSON.stringify(OPEN)} } } }) { nodes {
  identifier title url updatedAt priority team { key } project { name } labels { nodes { name color } } ${STATE}
  parent { identifier title url ${STATE} } children { nodes { state { type } } } } } } }`;
const REF = "identifier title url state { name type color }";
const ONE = `query($id: String!) { organization { urlKey } issue(id: $id) {
  identifier title url description branchName priorityLabel priority estimate dueDate
  cycle { number name } team { key name } project { name } assignee { name displayName }
  labels { nodes { name color } } state { name type color } parent { ${REF} }
  children { nodes { ${REF} } } relations { nodes { type relatedIssue { ${REF} } } }
  inverseRelations { nodes { type issue { ${REF} } } } attachments { nodes { title url sourceType } } } }`;

// Runs a command line tool the app may not find on its own PATH.
async function tool(name, args) {
  for (const cmd of [name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`]) {
    try {
      const r = await exec(cmd, args, { timeout: 20_000 });
      if (r.code !== 127) return r;
    } catch {}
  }
  return null;
}

async function linear(doc, variables, workspace) {
  const args = ["api", doc];
  for (const [k, v] of Object.entries(variables ?? {})) args.push("--variable", `${k}=${v}`);
  if (workspace) args.push("--workspace", workspace);
  const r = await tool("linear", args);
  if (!r) return { error: "The linear command isn't installed." };
  if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().split("\n")[0] || "Linear didn't answer." };
  try {
    const json = JSON.parse(r.stdout);
    return json.errors ? { error: json.errors[0]?.message ?? "Linear returned an error." } : json.data;
  } catch {
    return { error: "Linear's answer wasn't JSON." };
  }
}

// Every Hermes in the app, orchestrator tabs first.
function hermeses() {
  return agents().filter((a) => a.app === "hermes")
    .sort((a, b) => Number(b.tab_name === "Orchestrator") - Number(a.tab_name === "Orchestrator"));
}

// Where Start sends `/issue`: one Hermes, or null when it has to ask.
function target(org) {
  const all = hermeses(), space = spaces().find((s) => s.active);
  const here = all.filter((a) => a.space === space?.id);
  if (here.length) return here[0];
  // A space's first name part ("freepress" in "freepress/mobile") that starts the
  // Linear workspace's name ("freepressai"), or the other way round.
  const matches = (a) => {
    const name = a.space_name.split("/")[0].toLowerCase();
    return Boolean(org) && name.length > 2 && (org.startsWith(name) || name.startsWith(org));
  };
  const spacesFound = [...new Set(all.filter(matches).map((a) => a.space))];
  if (spacesFound.length !== 1) return null;
  return all.find((a) => a.space === spacesFound[0]);
}

async function send(agent, id) {
  const r = await hc(["send", agent.address, `/issue ${id}`]);
  const where = `${agent.space_name} / ${agent.tab_name}`;
  if (r.code === 0) {
    notify({ title: `Sent /issue ${id}`, body: `To Hermes in ${where}.`, level: "success",
      action: { name: "pane.focus", args: { terminal: agent.address } } });
  } else {
    notify({ title: `Couldn't send /issue ${id}`, body: (r.stderr || r.stdout).trim() || where, level: "error" });
  }
}

function start(id, org) {
  const agent = target(org);
  if (agent) return send(agent, id);
  if (!hermeses().length) {
    notify({ title: "No Hermes to start it", body: "Open an orchestrator Hermes first.", level: "warning" });
    return;
  }
  openOverlay({ mod: "joonassandell-linear", props: { pick: id }, kind: "dialog", width: 420 });
}

// The issue a space was started for, from its branch or name: feature/dev-1234-... or
// fp/m/dev-1234-... give "DEV-1234".
function spaceIssue(space) {
  for (const text of [space?.branch, space?.name]) {
    const m = (text ?? "").split("/").pop().match(/^([a-z]+)-(\d+)-/i);
    if (m) return `${m[1].toUpperCase()}-${m[2]}`;
  }
  return null;
}

// The space whose branch or name ends in this issue's slug (feature/dev-1234-..., fp/m/dev-1234-...),
// once it's been started.
function worktree(id) {
  const key = id.toLowerCase();
  const named = (text) => (text ?? "").toLowerCase().split("/").pop().startsWith(`${key}-`);
  return spaces().find((s) => named(s.branch) || named(s.name)) ?? null;
}

// Start, or Go to its space when it already has one.
function startButton(id, org, t) {
  const space = worktree(id);
  if (space) return button(`go-${id}`, "Go to", t, () => run("space.select", { id: space.id }));
  return button(`start-${id}`, "Start", t, () => start(id, org), true);
}

// Opens a linear.app address in the Linear desktop app, not the browser.
function openInApp(url) {
  return exec("/usr/bin/open", ["-a", "Linear", url]);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Linear's short dates: "Dec 1" this year, "Jun 2026" before.
function shortDate(iso) {
  const d = new Date(iso), now = new Date();
  return d.getFullYear() === now.getFullYear() ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// Sections like Linear's "group by status": one per state, In Review before In Progress,
// then Todo, Backlog and Triage. In each, a sub-issue sits under its parent; when the
// parent isn't in that section (not mine, or another state), it heads them dimmed.
function sections(issues) {
  const groups = new Map();
  for (const i of issues) {
    const g = groups.get(i.state.name) ?? { state: i.state, issues: [] };
    g.issues.push(i);
    groups.set(i.state.name, g);
  }
  const ordered = [...groups.values()].sort((a, b) =>
    (ORDER[a.state.type] - ORDER[b.state.type]) || (b.state.position - a.state.position));
  for (const g of ordered) {
    // One level of nesting: an issue goes under its parent unless that parent is itself
    // nested here, so nothing gets lost two levels down.
    const here = new Map(g.issues.map((i) => [i.identifier, i]));
    const nests = (i) => Boolean(i.parent) && !(here.has(i.parent.identifier) && here.get(i.parent.identifier).parent && here.has(here.get(i.parent.identifier).parent.identifier));
    const tops = [], kids = new Map();
    for (const i of g.issues) {
      if (!nests(i)) { tops.push({ issue: i }); continue; }
      const parent = i.parent.identifier;
      if (!kids.has(parent)) {
        kids.set(parent, []);
        if (!here.has(parent)) tops.push({ issue: i.parent, ghost: true });
      }
      kids.get(parent).push(i);
    }
    g.rows = tops.map((t) => ({ ...t, children: kids.get(t.issue.identifier) ?? [] }));
  }
  return ordered;
}

// "16/34" as Linear counts it: closed sub-issues (done, canceled or duplicate) out of all.
function progress(issue) {
  const kids = issue.children?.nodes ?? [];
  if (!kids.length) return null;
  return `${kids.filter((c) => ["completed", "canceled", "duplicate"].includes(c.state.type)).length}/${kids.length}`;
}

// Linear's priority icons: an orange box for Urgent (1), three bars filled for High (2),
// two for Medium (3), one for Low (4), none for No priority (0).
const URGENT = "#f2683c";
function priorityIcon(priority, t, size = 14) {
  if (priority == null) return null;
  return svg(`mods/joonassandell-linear/priority/${priority}.svg`).size(size).flex_none()
    .text_color(priority === 1 ? URGENT : t.muted);
}

function chip(text, t, color) {
  return h_flex().flex_none().h(24).gap(6).items_center().px(9).rounded_full().border(1).border_color(t.border)
    .text_size(12).text_color(t.muted)
    .when(Boolean(color), (el) => el.child(div().size(8).rounded_full().bg(color)))
    .child(text);
}

function refreshIcon(spinning) {
  const icon = svg("mods/joonassandell-linear/refresh.svg").size(13);
  return spinning ? icon.spin(900) : icon;
}

function stateDot(state, size = 9) {
  return div().size(size).flex_none().rounded_full().bg(state?.color ?? "#888888");
}

function button(id, label, t, onClick, primary = false) {
  return div().id(id).flex_none().h(24).flex().items_center().px(9).rounded(6).text_size(12)
    .bg(primary ? t.accent : t.raised).text_color(primary ? t.background : t.foreground)
    .cursor_pointer().hover((s) => s.opacity(0.85))
    .on_click((e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(label);
}

export default class JoonassandellLinear extends View {
  init(_props, cx) {
    this.p = { ...(props() ?? {}) };
    // Opened bare (the palette's "Linear") in an issue's worktree space: show that issue.
    if (!this.p.issue && !this.p.pick && !this.p.workspace && !this.p.team) {
      const id = spaceIssue(spaces().find((s) => s.active));
      if (id) this.p.issue = id;
    }
    this.issues = []; this.issue = null; this.org = null; this.error = null; this.loading = true;
    this.query = "";
    this.input = InputState.new({ placeholder: "Filter issues…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    if (checking() || this.p.pick) { this.loading = false; return; }
    // Pane headers show a mod pane's folder name ("joonassandell-linear") until it's named:
    // "Linear" for lists, an issue's ID and title for its tab, like Linear's own top bar.
    cx.spawn(async (cx) => {
      await cx.sleep(300);
      for (const p of panes()) if (p.mod === "joonassandell-linear" && (!p.name || p.name === "joonassandell-linear")) run("pane.rename", { pane: p.pane, name: "Linear" });
    });
    cx.spawn((cx) => this.refresh(cx));
    cx.timer.every(POLL_MS, (cx) => { this.refresh(cx); });
    cx.timer.every(250, (cx) => {
      const req = shared("joonassandell-linear.goBack");
      if (this.past?.length && req?.pane === this.pane && req.at > (this.backAt ?? 0)) { this.backAt = req.at; this.back(cx); }
    });
  }

  async refresh(cx) {
    const data = this.p.issue
      ? await linear(ONE, { id: this.p.issue }, this.p.workspace)
      : await linear(LIST, null, this.p.workspace);
    this.loading = false;
    this.error = data?.error ?? null;
    if (!this.error) {
      this.org = data.organization?.urlKey?.toLowerCase() ?? null;
      if (this.p.issue) {
        this.issue = data.issue;
        // Name this tab's pane after the issue (only the pane showing this issue).
        const name = `${data.issue.identifier}  ${data.issue.title}`;
        if (this.listP && this.pane) run("pane.rename", { pane: this.pane, name });
        // This copy's pane: one in a tab named after the issue, or the palette's bare "Linear" tab,
        // but only in the issue's own space (renamed to the ID then, like the other issue tabs).
        for (const space of spaces()) {
          const own = spaceIssue(space) === data.issue.identifier;
          for (const tab of space.tabs) {
            const bare = own && tab.name === "Linear";
            if (tab.name !== data.issue.identifier && !bare) continue;
            for (const p of panes()) {
              if (p.mod !== "joonassandell-linear" || p.tab !== tab.id) continue;
              if (p.name !== name) run("pane.rename", { pane: p.pane, name });
              if (bare) run("tab.rename", { id: tab.id, name: data.issue.identifier });
            }
          }
        }
      } else {
        this.issues = data.viewer.assignedIssues.nodes;
      }
    }
    cx.notify();
  }

  // The dialog Start opens: every Hermes, click one to send.
  pickView(t) {
    const id = this.p.pick;
    const close = () => closeOverlay(this.p.overlay);
    return v_flex().size_full().p(16).gap(10).bg(t.popover).text_size(12.8).text_color(t.foreground)
      .child(div().text_size(14).child(`Start ${id} in which Hermes?`))
      .children(hermeses().map((a) => h_flex().id(`pick-${a.address}`).gap(8).items_center().px(10).py(7).rounded(6)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => { close(); send(a, id); })
        .child(div().flex_1().child(a.space_name))
        .child(div().text_color(t.dim).child(a.tab_name))))
      .child(h_flex().justify_end().child(button("pick-cancel", "Cancel", t, close)));
  }

  row(issue, t, { ghost = false, nested = false } = {}) {
    const meta = !ghost && [issue.project?.name].filter(Boolean);
    return h_flex().id(`issue-${issue.identifier}`).h(44).flex_none().relative().gap(8).items_center().pl(nested ? 58 : 34).pr(18).rounded(6)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      // A click opens the issue in this tab, with a way back to the list.
      .on_click((_e, cx) => this.openHere(issue.identifier, cx))
      // As wide as the longest ID in the list (13px text is about 8px a character), like Linear.
      // A sub-issue's tree line runs under the parent's ID, inside the row so its hover is full width.
      .when(nested, (el) => el.child(div().absolute().left(34).top(0).bottom(0).w(1).bg(t.border)))
      .child(div().w(this.idWidth ?? 70).flex_none().text_color(t.dim).child(issue.identifier))
      .child(stateDot(issue.state, 12))
      .child(div().flex_1().min_w(0).truncate().text_color(ghost ? t.dim : t.foreground).child(issue.title))
      // Priority sits with the chips, so a list where only some issues have one keeps its IDs in place.
      .when(!ghost && Boolean(issue.priority), (el) => el.child(priorityIcon(issue.priority, t)))
      .when(!ghost && Boolean(progress(issue)), (el) => el.child(chip(progress(issue), t)))
      .when(!ghost, (el) => el.children(issue.labels.nodes.map((l) => chip(l.name, t, l.color))))
      .when(Boolean(meta?.length), (el) => el.children(meta.map((m) => chip(m, t))))
      .when(!ghost, (el) => el
        .child(button(`open-${issue.identifier}`, "↗", t, () => openInApp(issue.url)))
        .child(startButton(issue.identifier, this.org, t))
        .child(div().w(58).flex_none().flex().justify_end().text_color(t.dim).text_size(12).child(shortDate(issue.updatedAt))));
  }

  // Shows an issue in this tab; the list's props are kept for Back.
  // The pane header (joonassandell-pane) draws Back for panes listed in shared
  // "joonassandell-linear.back", and asks for it by setting "joonassandell-linear.goBack".
  setBack(on) {
    const pane = this.pane, all = { ...(shared("joonassandell-linear.back") ?? {}) };
    if (!pane) return;
    if (on) all[pane] = true; else delete all[pane];
    setShared("joonassandell-linear.back", all);
  }

  // Browser-style history in this tab: the list, then issues opened from it. Back and forward
  // come from the pane header's arrow or the mouse's back and forward buttons.
  openHere(id, cx) {
    // A click focuses this pane, so the focused Linear pane is this copy's.
    this.pane ??= panes().find((p) => p.mod === "joonassandell-linear" && p.focused)?.pane ?? null;
    this.listP ??= { ...this.p };
    (this.past ??= []).push({ ...this.p });
    this.future = [];
    this.show({ ...this.listP, issue: id }, cx);
  }

  back(cx) {
    if (!this.past?.length) return;
    (this.future ??= []).push({ ...this.p });
    this.show(this.past.pop(), cx);
  }

  forward(cx) {
    if (!this.future?.length) return;
    this.past.push({ ...this.p });
    this.show(this.future.pop(), cx);
  }

  show(p, cx) {
    this.p = p;
    this.issue = null; this.error = null; this.loading = true;
    this.setBack(this.past.length > 0);
    if (!p.issue && this.pane) run("pane.rename", { pane: this.pane, name: "Linear" });
    cx.notify();
    cx.spawn((cx) => this.refresh(cx));
  }

  // The team this tab shows: "all" or a key. Each tab keeps its own (by pane).
  get team() {
    return this.p.team ?? (shared("joonassandell-linear.team") ?? {})[this.p.pane ?? "global"] ?? "all";
  }
  setTeam(team) {
    const all = { ...(shared("joonassandell-linear.team") ?? {}) };
    all[this.p.pane ?? "global"] = team;
    setShared("joonassandell-linear.team", all);
  }

  listView(t) {
    const q = this.query.trim().toLowerCase(), team = this.team;
    const teams = [...new Set(this.issues.map((i) => i.team.key))].sort();
    const shown = this.issues.filter((i) => (team === "all" || i.team.key === team)
      && (!q || `${i.identifier} ${i.title} ${i.labels.nodes.map((l) => l.name).join(" ")} ${i.parent?.title ?? ""}`.toLowerCase().includes(q)));
    this.collapsed ??= new Set();
    this.idWidth = Math.ceil(Math.max(5, ...shown.map((i) => i.identifier.length)) * 8);
    const body = [];
    for (const g of sections(shown)) {
      const closed = this.collapsed.has(g.state.name);
      body.push(h_flex().id(`section-${g.state.name}`).h(36).flex_none().gap(8).items_center().pl(14).pr(18).mt(body.length ? 2 : 0).mb(2).rounded(6)
        .bg(t.raised).cursor_pointer()
        .on_click((_e, cx) => { closed ? this.collapsed.delete(g.state.name) : this.collapsed.add(g.state.name); cx.notify(); })
        .child(div().w(12).text_size(10).text_color(t.dim).child(closed ? "▸" : "▾"))
        .child(stateDot(g.state, 12))
        .child(div().child(g.state.name))
        .child(div().text_color(t.dim).child(String(g.issues.length))));
      if (closed) continue;
      for (const r of g.rows) {
        body.push(this.row(r.issue, t, { ghost: r.ghost }));
        if (r.children.length) {
          body.push(...r.children.map((c) => this.row(c, t, { nested: true })));
        }
      }
    }
    const teamChip = (key, label) => div().id(`team-${key}`).px(9).py(3).rounded(6).cursor_pointer()
      .bg(team === key ? t.selected ?? t.raised : t.background).text_color(team === key ? t.foreground : t.dim)
      .hover((s) => s.text_color(t.foreground))
      .on_click(() => this.setTeam(key))
      .child(label);
    return v_flex().size_full().bg(t.background).text_size(13).text_color(t.foreground)
      .child(h_flex().flex_none().h(44).gap(10).items_center().px(24).border_b(1).border_color(t.border)
        .child(div().text_color(t.dim).child(this.loading ? "Loading…" : `${shown.length} assigned to me`))
        .when(!this.p.team && teams.length > 1, (el) => el.child(h_flex().gap(2)
          .child(teamChip("all", "All")).children(teams.map((k) => teamChip(k, k)))))
        .child(div().flex_1())
        .child(Input.new(this.input).w(220).text_size(12.4))
        .child(button("refresh", refreshIcon(this.loading), t, (cx) => { this.loading = true; cx.notify(); cx.spawn((cx) => this.refresh(cx)); })))
      .when(Boolean(this.error), (el) => el.child(div().p(16).text_color(t.ansi1).child(this.error)))
      .child(v_flex().id("linear-list").flex_1().min_h(0).px(14).py(10).overflow_y_scroll().children(body));
  }

  // One issue, laid out like Linear's issue page: the title and description in a column,
  // and the actions and properties in a sidebar on the right.
  issueView(t) {
    const i = this.issue;
    if (!i) {
      return div().size_full().p(24).bg(t.background).text_size(13)
        .text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? "Loading…");
    }
    const ws = this.p.workspace ? { workspace: this.p.workspace } : {};
    const newTab = (id) => run("tab.new", { name: id, mod: "joonassandell-linear", props: { issue: id, ...ws } });
    // Inside the list's tab, linked issues open in place too; in an issue's own tab, as new tabs.
    const openTab = (id, cx) => (this.listP ? this.openHere(id, cx) : newTab(id));
    const ref = (r, key) => h_flex().id(`${key}-${r.identifier}`).gap(8).items_center().h(28).px(8).mx(-8).rounded(6)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => openTab(r.identifier, cx))
      .child(stateDot(r.state, 12))
      .child(div().flex_1().min_w(0).truncate().child(r.title));
    const heading = (text) => div().mt(24).mb(6).text_size(12.5).text_color(t.dim).child(text);
    const prop = (dot, text, dim = false) => h_flex().gap(10).items_center().h(28)
      .child(div().w(14).flex().justify_center().child(dot))
      .child(div().truncate().text_color(dim ? t.dim : t.foreground).child(text));
    const related = [...i.relations.nodes.map((r) => r.relatedIssue), ...i.inverseRelations.nodes.map((r) => r.issue)];
    const kids = i.children.nodes;
    const cycle = i.cycle ? (i.cycle.name ?? `Cycle ${i.cycle.number}`) : null;

    const actions = h_flex().flex_wrap().gap(6).items_center().mb(24)
      .when(worktree(i.identifier)?.active !== true, (el) => el.child(startButton(i.identifier, this.org, t)))
      .child(button("open", "Linear ↗", t, () => openInApp(i.url)))
      .when(Boolean(this.listP), (el) => el.child(button("new-tab", "Tab ↗", t, () => newTab(i.identifier))))
      .child(button("refresh", refreshIcon(this.loading), t, (cx) => {
        this.loading = true; cx.notify(); cx.spawn((cx) => this.refresh(cx));
      }));

    const main = v_flex().id("linear-issue").flex_1().min_w(0).min_h(0).overflow_y_scroll()
      .child(v_flex().w_full().max_w(760).px(56).pt(36).pb(48)
        .when(Boolean(i.parent), (el) => el.child(h_flex().id("parent").gap(6).items_center().mb(10).text_color(t.dim)
          .cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => openTab(i.parent.identifier, cx))
          .child(div().child(`Sub-issue of ${i.parent.identifier}`))
          .child(div().truncate().child(i.parent.title))))
        .child(div().text_size(22).font_weight(600).line_height(1.35).child(i.title))
        .child(div().mt(16).text_size(14).line_height(1.6)
          .child(TextView.markdown("linear-description", i.description || "_No description._")))
        .when(kids.length > 0, (el) => el
          .child(h_flex().mt(28).mb(6).gap(8).items_center()
            .child(div().text_size(14).font_weight(600).child("Sub-issues"))
            .child(div().text_color(t.dim).child(progress(i) ?? "")))
          .children(kids.map((k) => ref(k, "child")))));

    const side = v_flex().id("linear-side").w(300).flex_none().min_h(0).px(28).pt(28).pb(40)
      .border_l(1).border_color(t.border).overflow_y_scroll().text_size(13)
      .child(actions)
      .when(i.attachments.nodes.length > 0, (el) => el
        .child(div().mb(6).text_size(12.5).text_color(t.dim).child(i.attachments.nodes.some((a) => a.sourceType === "github") ? "Diffs" : "Links"))
        .children(i.attachments.nodes.map((a, n) => h_flex().id(`att-${n}`).gap(10).items_center().h(28).px(8).mx(-8).rounded(6)
          .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => exec("/usr/bin/open", [a.url]))
          .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none().text_color(t.ansi2))
          .child(div().truncate().child(a.title)))))
      .child(i.attachments.nodes.length ? heading("Properties") : div().mb(6).text_size(12.5).text_color(t.dim).child("Properties"))
      .child(prop(stateDot(i.state, 12), i.state.name))
      .child(prop(div().text_color(t.dim).child("⬡"), i.team.name))
      .child(prop(priorityIcon(i.priority ?? 0, t), i.priority ? i.priorityLabel : "No priority", !i.priority))
      .child(prop(div().size(12).rounded_full().bg(t.raised), i.assignee?.displayName ?? "Assign", !i.assignee))
      .when(i.estimate != null, (el) => el.child(prop(div().text_color(t.dim).child("△"), `${i.estimate} points`)))
      .when(Boolean(i.dueDate), (el) => el.child(prop(div().text_color(t.dim).child("◷"), `Due ${shortDate(i.dueDate)}`)))
      .when(Boolean(cycle), (el) => el.child(prop(div().text_color(t.dim).child("◌"), cycle)))
      .child(heading("Labels"))
      .child(i.labels.nodes.length
        ? h_flex().flex_wrap().gap(6).children(i.labels.nodes.map((l) => chip(l.name, t, l.color)))
        : div().text_color(t.dim).child("No labels"))
      .child(heading("Project"))
      .child(prop(div().text_color(t.dim).child("⬡"), i.project?.name ?? "No project", !i.project))
      .when(related.length > 0, (el) => el.child(heading("Related")).children(related.map((r) => ref(r, "rel"))));

    return h_flex().size_full().items_start().bg(t.background).text_size(13).text_color(t.foreground)
      .child(main).child(side);
  }

  render() {
    const t = theme();
    if (this.p.pick) return this.pickView(t);
    return div().size_full()
      .on_mouse_down("back", (_e, cx) => this.back(cx))
      .on_mouse_down("forward", (_e, cx) => this.forward(cx))
      .child(this.p.issue ? this.issueView(t) : this.listView(t));
  }
}
