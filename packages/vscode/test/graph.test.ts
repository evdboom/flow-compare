import { afterEach, expect, it, vi } from "vitest";
import type cytoscape from "cytoscape";
import type { CheckedFlow } from "@flow-compare/core";
import { Uri } from "vscode";
import { GraphPanel, type GraphMessage, type GraphState } from "../src/graph";
import { FlowSession } from "../src/session";

const graph = vi.hoisted(() => ({ cy: undefined as cytoscape.Core | undefined }));
const host = vi.hoisted(() => ({ checkFlow: vi.fn(), createWebviewPanel: vi.fn(), showErrorMessage: vi.fn(), openWorkingFile: vi.fn() }));
vi.mock("@flow-compare/core", () => ({ changedSince: async () => new Set<string>(), checkFlow: host.checkFlow, repoDirectory: () => ".", workingTopLevel: async () => "." }));
vi.mock("../src/diff", async (importOriginal) => ({ ...await importOriginal<object>(), openWorkingFile: host.openWorkingFile }));
vi.mock("vscode", () => ({
  commands: { executeCommand: vi.fn() },
  EventEmitter: class<T> {
    private listeners = new Set<(value: T) => void>();
    event = (listener: (value: T) => void) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value: T) { this.listeners.forEach((listener) => listener(value)); }
    dispose() { this.listeners.clear(); }
  },
  RelativePattern: class {},
  Uri: { file: (fsPath: string) => ({ fsPath }), joinPath: vi.fn() },
  ViewColumn: { Active: 1 },
  window: { createWebviewPanel: host.createWebviewPanel, onDidChangeWindowState: () => ({ dispose() {} }), showErrorMessage: host.showErrorMessage },
  workspace: { createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }) },
}));
vi.mock("cytoscape", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof cytoscape }>();
  const create = Object.assign((options: cytoscape.CytoscapeOptions) => {
    const cy = actual.default({ headless: true, autounselectify: options.autounselectify });
    const layout = cy.layout.bind(cy);
    vi.spyOn(cy, "layout").mockImplementation(() => layout({ name: "preset" }));
    graph.cy = cy;
    return cy;
  }, { use: vi.fn() });
  return { default: create };
});

const page = { activeElement: undefined as Element | undefined };

class Element {
  className = "";
  value = "";
  hidden = false;
  clientWidth = 1000;
  clientHeight = 600;
  offsetWidth = 120;
  offsetHeight = 80;
  isConnected = true;
  style: Record<string, string> = {};
  children: Element[] = [];
  private text = "";
  private readonly listeners = new Map<string, ((event: object) => void)[]>();
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  set textContent(text: string) { this.text = text; this.detach(); }
  get firstElementChild() { return this.children[0] ?? null; }
  replaceChildren(...children: Element[]) { this.text = ""; this.detach(); this.children = children; }
  appendChild(child: Element) { this.children.push(child); }
  // As in a browser, removed elements are disconnected and a removed focused element loses focus.
  private detach() {
    for (const child of this.children) {
      if (child.contains(page.activeElement)) page.activeElement = undefined;
      child.disconnect();
    }
    this.children = [];
  }
  private disconnect(): void {
    this.isConnected = false;
    this.children.forEach((child) => child.disconnect());
  }
  append(..._children: unknown[]) {}
  setAttribute() {}
  contains(other: unknown): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  getBoundingClientRect() { return { left: 10, top: 20, bottom: 40 }; }
  focus() { page.activeElement = this; }
  addEventListener(type: string, listener: (event: object) => void) { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  dispatch(type: string, event: object = {}) { this.listeners.get(type)?.forEach((listener) => listener({ preventDefault() {}, ...event })); }
}

afterEach(() => {
  graph.cy?.destroy();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup() {
  const elements = new Map(["graph", "title", "tour", "details", "layout", "menu"].map((id) => [id, new Element()]));
  const menu = elements.get("menu")!;
  menu.hidden = true;
  const details = elements.get("details")!;
  details.textContent = "Graph help";
  const postMessage = vi.fn<(message: GraphMessage) => void>();
  let render: ((event: { data: GraphState }) => void) | undefined;
  vi.stubGlobal("document", {
    body: {},
    documentElement: { clientWidth: 900, clientHeight: 500 },
    get activeElement() { return page.activeElement; },
    getElementById: (id: string) => elements.get(id),
    createElement: () => new Element(),
  });
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#888" }));
  vi.stubGlobal("Option", Element);
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("acquireVsCodeApi", () => ({ postMessage }));
  vi.stubGlobal("window", { innerWidth: 900, addEventListener: (name: string, callback: typeof render) => { if (name === "message") render = callback; } });
  await import("../media/graph.js");
  expect(postMessage).toHaveBeenCalledWith({ type: "width", width: 900 });
  const state: GraphState = {
    flowRevision: 1,
    title: "Review",
    multiRepo: true,
    nodes: ["first", "second"].map((id) => ({ id, repo: id, label: id, file: `${id}.ts`, remark: `${id} details`, reviewStates: { "": "Not reviewed" }, reviewedIn: [], localChanges: false })),
    edges: [{ from: "first", to: "second", kind: "calls", remark: "Edge details" }],
    tours: [],
  };
  render!({ data: state });
  return { cy: graph.cy!, container: elements.get("graph")!, details, menu, postMessage, render: render!, state };
}

function flowFixture(file: string): CheckedFlow {
  const node = { id: "shared", repo: "app", file: `${file}.ts`, remark: "Change" };
  return {
    file,
    doc: {
      version: 1, title: file, status: "curated",
      repos: [{ id: "app", path: ".", base: "main", head: "feature", baseSha: "a".repeat(40), headSha: "b".repeat(40) }],
      nodes: [node], edges: [], ignored: [],
      tours: [{ id: "review", title: "Review tour", steps: [node.id] }],
    },
    changes: new Map([["app", [{ path: node.file, status: "added", binary: false, hunks: [] }]]]),
    issues: [],
  };
}

it("selects on tap, opens only on double-tap, and keeps selected node details across edge hover", async () => {
  const { cy, details, postMessage, render, state } = await setup();
  const center = vi.spyOn(cy, "center");
  postMessage.mockClear();
  cy.getElementById("first").emit("tap");
  expect(postMessage.mock.calls).toEqual([[{ type: "select", id: "first", tourId: undefined }]]);
  expect(cy.elements(".selected").map((node) => node.id())).toEqual(["first"]);
  expect(details.children.some((element) => element.textContent === "first details")).toBe(true);
  const selectedDetails = details.children;
  cy.edges().emit("mousemove");
  expect(cy.edges(".hovered").length).toBe(1);
  expect(details.children).toBe(selectedDetails);
  render!({ data: { ...state, selectedNode: "first" } });
  expect(center).not.toHaveBeenCalled(); // Keep the node under the pointer for the second click.
  cy.getElementById("first").emit("dbltap");
  expect(postMessage).toHaveBeenLastCalledWith({ type: "open", id: "first", tourId: undefined });
  render!({ data: { ...state, selectedNode: "first", focusSelection: true } });
  expect(center).toHaveBeenCalledWith(cy.getElementById("first"));
  center.mockClear();
  render!({ data: { ...state, selectedNode: "second" } });
  expect(cy.elements(".selected").map((node) => node.id())).toEqual(["second"]);
  expect(center).toHaveBeenCalled();
  expect(details.children.some((element) => element.textContent === "second details")).toBe(true);
});

function rightClick(element: cytoscape.SingularElementArgument | cytoscape.Core, release = element) {
  element.emit("cxttapstart");
  release.emit({ type: "cxttap", renderedPosition: { x: 50, y: 60 } } as unknown as string);
}

const menuLabels = (menu: Element) => menu.children.map((item) => item.textContent);
const choose = (menu: Element, label: string) => menu.children.find((item) => item.textContent === label)!.dispatch("click");

it("suppresses the webview's default context menu on the graph and the node menu, so the node menu is not covered", async () => {
  const { container, menu } = await setup();
  for (const target of [container, menu]) {
    const preventDefault = vi.fn();
    target.dispatch("contextmenu", { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  }
  const preventDefault = vi.fn();
  menu.dispatch("mousedown", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
});

it("right-click opens a node menu in the displayed review scope without changing selection", async () => {
  const { cy, menu, postMessage, render, state } = await setup();
  render({ data: { ...state, selectedNode: "first" } });
  postMessage.mockClear();
  rightClick(cy.getElementById("second"));
  expect(menu.hidden).toBe(false);
  expect(menu.style).toEqual({ left: "60px", top: "80px" });
  expect(menuLabels(menu)).toEqual(["Mark Reviewed", "Open Diff", "Open File"]);
  expect(postMessage).not.toHaveBeenCalled();
  choose(menu, "Mark Reviewed");
  expect(menu.hidden).toBe(true);
  expect(postMessage).toHaveBeenLastCalledWith({ type: "review", id: "second", tourId: undefined, reviewed: true, flowRevision: 1 });

  const reviewedInTour = { ...state.nodes[1], reviewStates: { "": "Not reviewed", review: "Reviewed here" } } as const;
  render({
    data: {
      ...state,
      selectedNode: "first",
      nodes: [state.nodes[0], reviewedInTour],
      tours: [{ id: "review", title: "Review tour", steps: ["first", "second"] }],
      current: { tourId: "review", index: 0 },
    },
  });
  rightClick(cy.getElementById("second"));
  expect(menuLabels(menu)).toEqual(["Clear Review", "Open Diff", "Open File"]);
  choose(menu, "Clear Review");
  rightClick(cy.getElementById("second"));
  choose(menu, "Open Diff");
  rightClick(cy.getElementById("second"));
  choose(menu, "Open File");
  expect(postMessage.mock.calls.slice(1)).toEqual([
    [{ type: "review", id: "second", tourId: "review", reviewed: false, flowRevision: 1 }],
    [{ type: "open", id: "second", tourId: "review" }],
    [{ type: "openFile", id: "second", flowRevision: 1 }],
  ]);

  for (const target of [cy.getElementById("repo:first"), cy.edges().first(), cy]) rightClick(target);
  rightClick(cy.getElementById("first"), cy.getElementById("second"));
  expect(menu.hidden).toBe(true);
  expect(postMessage).toHaveBeenCalledTimes(4);
  expect(cy.elements(".selected").map((node) => node.id())).toEqual(["first"]);
});

it("keeps an open menu current, closes it on another flow revision and supports the keyboard", async () => {
  const { cy, details, menu, postMessage, render, state } = await setup();
  render({ data: { ...state, selectedNode: "first" } });
  const actions = details.children.find((child) => child.textContent === "Actions…")!;
  actions.focus();
  actions.dispatch("click");
  expect(menu.hidden).toBe(false);
  expect(page.activeElement).toBe(menu.children[0]);
  menu.dispatch("keydown", { key: "ArrowUp" });
  expect(page.activeElement?.textContent).toBe("Open File");
  menu.dispatch("keydown", { key: "Escape" });
  expect(menu.hidden).toBe(true);
  expect(page.activeElement).toBe(actions);
  actions.dispatch("click");
  menu.dispatch("keydown", { key: "Tab" });
  expect(menu.hidden).toBe(true);
  expect(page.activeElement).toBe(actions);

  rightClick(cy.getElementById("first"));
  render({ data: { ...state, selectedNode: "first", nodes: [{ ...state.nodes[0], reviewStates: { "": "Reviewed here" }, localChanges: true }, state.nodes[1]] } });
  expect(menuLabels(menu)).toEqual(["Clear Review", "Open Diff", "Open File"]);
  expect(cy.getElementById("first").data("label")).toBe("✓ first ✎");
  expect(details.textContent).toContain("Changed locally");
  render({ data: { ...state, flowRevision: 2 } });
  expect(menu.hidden).toBe(true);
  expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "review" }));
});

it("keeps keyboard focus in an open menu and returns it to the new Actions button after a same-revision render", async () => {
  const { details, menu, render, state } = await setup();
  const selected = { ...state, selectedNode: "first" };
  render({ data: selected });
  details.children.find((child) => child.textContent === "Actions…")!.focus();
  details.children.find((child) => child.textContent === "Actions…")!.dispatch("click");
  menu.dispatch("keydown", { key: "ArrowDown" });
  expect(page.activeElement?.textContent).toBe("Open Diff");

  render({ data: { ...selected, nodes: [{ ...state.nodes[0], localChanges: true }, state.nodes[1]] } });
  expect(page.activeElement).toBe(menu.children[1]);
  menu.dispatch("keydown", { key: "ArrowDown" });
  expect(page.activeElement?.textContent).toBe("Open File");
  menu.dispatch("keydown", { key: "Escape" });
  expect(menu.hidden).toBe(true);
  const actions = details.children.find((child) => child.textContent === "Actions…")!;
  expect(actions.isConnected).toBe(true);
  expect(page.activeElement).toBe(actions);
});

it("keeps an Actions button that had focus focused after a render", async () => {
  const { details, render, state } = await setup();
  const selected = { ...state, selectedNode: "first" };
  render({ data: selected });
  details.children.find((child) => child.textContent === "Actions…")!.focus();
  render({ data: { ...selected, nodes: [{ ...state.nodes[0], localChanges: true }, state.nodes[1]] } });
  expect(page.activeElement).toBe(details.children.find((child) => child.textContent === "Actions…"));
});

it("rejects menu actions from an earlier flow revision, then applies fresh ones", async () => {
  const { cy, menu, postMessage, render } = await setup();
  const sent = vi.fn<(state: GraphState) => void>();
  let receive: (message: GraphMessage) => Promise<void>;
  host.createWebviewPanel.mockReturnValue({
    webview: {
      asWebviewUri: () => "graph.js",
      onDidReceiveMessage: (listener: typeof receive) => { receive = listener; },
      postMessage: sent,
    },
    onDidDispose() {},
    dispose() {},
  });
  host.checkFlow.mockImplementation(async (file: string) => flowFixture(file));
  const values = new Map<string, unknown>();
  function get<T>(key: string): T | undefined;
  function get<T>(key: string, fallback: T): T;
  function get<T>(key: string, fallback?: T): T | undefined {
    return (values.get(key) as T | undefined) ?? fallback;
  }
  const session = new FlowSession({
    get,
    keys: () => [...values.keys()],
    update: async (key, value) => { values.set(key, value); },
  });
  const panel = new GraphPanel(Uri.file("."), session, vi.fn());
  const nodeId = "shared";
  const review = () => session.reviewState(session.node(nodeId)!, "review");
  const renderLatest = () => render({ data: sent.mock.lastCall![0] });
  const deliver = () => receive(postMessage.mock.lastCall![0]);
  try {
    await session.load("first.flow.yaml");
    panel.show();
    await receive!({ type: "ready" });
    renderLatest();
    rightClick(cy.getElementById(nodeId));
    choose(menu, "Mark Reviewed");
    rightClick(cy.getElementById(nodeId));
    choose(menu, "Open File");

    // Both messages were posted for the first flow and arrive after the second one loaded.
    await session.load("second.flow.yaml");
    await receive!(postMessage.mock.calls.at(-2)![0]);
    await deliver();
    expect(review()).toBe("Not reviewed");
    expect(host.openWorkingFile).not.toHaveBeenCalled();
    expect(host.showErrorMessage).toHaveBeenCalledTimes(2);
    expect(host.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Open the node's menu again"));

    renderLatest();
    rightClick(cy.getElementById(nodeId));
    await session.reload();
    renderLatest();
    expect(menu.hidden).toBe(true);

    rightClick(cy.getElementById(nodeId));
    choose(menu, "Mark Reviewed");
    await deliver();
    expect(sent.mock.lastCall![0].nodes[0].reviewStates.review).toBe("Reviewed here");
    renderLatest();
    rightClick(cy.getElementById(nodeId));
    choose(menu, "Clear Review");
    await deliver();
    expect(review()).toBe("Not reviewed");
    rightClick(cy.getElementById(nodeId));
    choose(menu, "Open File");
    await deliver();
    expect(host.openWorkingFile).toHaveBeenCalledWith(session, session.node(nodeId));
    expect(host.showErrorMessage).toHaveBeenCalledTimes(2);
  } finally {
    panel.dispose();
    session.dispose();
  }
});

it("clears selection on a repository group and previews edges and nodes until the pointer leaves", async () => {
  const { cy, details, render, state } = await setup();
  render({ data: { ...state, selectedNode: "first" } });
  cy.getElementById("repo:first").emit("tap");
  expect(cy.elements(".selected").empty()).toBe(true);
  expect(details.textContent).toBe("Graph help");
  cy.edges().emit("mousemove");
  expect(cy.edges(".hovered").length).toBe(1);
  expect(details.textContent).toContain("Edge details");
  cy.getElementById("second").emit("mousemove");
  expect(cy.elements(".hovered").map((element) => element.id())).toEqual(["second"]);
  expect(details.textContent).toContain("second details");
  cy.emit("mouseout");
  expect(cy.elements(".hovered").empty()).toBe(true);
  expect(details.textContent).toBe("Graph help");
});

it("pins edge details until clicking the background or navigating a tour", async () => {
  const { cy, details, postMessage, render, state } = await setup();
  const tourState: GraphState = {
    ...state,
    selectedNode: "first",
    tours: [{ id: "repeat", title: "Repeated step", steps: ["first", "first", "second"] }],
    current: { tourId: "repeat", index: 0 },
  };
  render({ data: tourState });
  postMessage.mockClear();
  const edge = cy.edges().first();
  edge.emit("tap");
  expect(cy.elements(".selected").map((element) => element.id())).toEqual([edge.id()]);
  expect(postMessage).not.toHaveBeenCalled();
  cy.getElementById("second").emit("mousemove");
  expect(details.textContent).toContain("Edge details");
  render({ data: tourState });
  expect(edge.hasClass("selected")).toBe(true);
  cy.emit("tap");
  expect(cy.elements(".selected").empty()).toBe(true);
  expect(details.textContent).toBe("Graph help");
  edge.emit("tap");
  render({ data: { ...tourState, current: { tourId: "repeat", index: 1 } } });
  expect(cy.elements(".selected").map((node) => node.id())).toEqual(["first"]);
  expect(details.children.some((element) => element.textContent === "first details")).toBe(true);
});

it("can render and select an edge when a flow node is named e0", async () => {
  const { cy, details, render, state } = await setup();
  render({ data: { ...state, nodes: [{ ...state.nodes[0], id: "e0" }, state.nodes[1]], edges: [{ ...state.edges[0], from: "e0" }] } });
  cy.edges().emit("tap");
  expect(cy.getElementById("e0").isNode()).toBe(true);
  expect(cy.edges(".selected").length).toBe(1);
  expect(details.textContent).toContain("e0 → second (calls)");
});
