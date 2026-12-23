import { afterEach, expect, it, vi } from "vitest";
import type cytoscape from "cytoscape";
import type { CheckedFlow } from "@flow-compare/core";
import { Uri } from "vscode";
import { GraphPanel, type GraphMessage, type GraphState } from "../src/graph";
import { FlowSession } from "../src/session";

const graph = vi.hoisted(() => ({ cy: undefined as cytoscape.Core | undefined }));
const host = vi.hoisted(() => ({ checkFlow: vi.fn(), createWebviewPanel: vi.fn(), showErrorMessage: vi.fn() }));
vi.mock("@flow-compare/core", () => ({ checkFlow: host.checkFlow, repoDirectory: () => "." }));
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
  window: { createWebviewPanel: host.createWebviewPanel, showErrorMessage: host.showErrorMessage },
  workspace: { createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }) },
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

class Element {
  className = "";
  value = "";
  clientWidth = 1000;
  clientHeight = 600;
  children: Element[] = [];
  private text = "";
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  set textContent(text: string) { this.text = text; this.children = []; }
  replaceChildren(...children: Element[]) { this.text = ""; this.children = children; }
  appendChild(child: Element) { this.children.push(child); }
  append(..._children: unknown[]) {}
  addEventListener() {}
}

afterEach(() => {
  graph.cy?.destroy();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup() {
  const elements = new Map(["graph", "title", "tour", "details", "layout"].map((id) => [id, new Element()]));
  const details = elements.get("details")!;
  details.textContent = "Graph help";
  const postMessage = vi.fn<(message: GraphMessage) => void>();
  let render: ((event: { data: GraphState }) => void) | undefined;
  vi.stubGlobal("document", { body: {}, getElementById: (id: string) => elements.get(id), createElement: () => new Element() });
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
    nodes: ["first", "second"].map((id) => ({ id, repo: id, label: id, file: `${id}.ts`, remark: `${id} details`, reviewStates: { "": "Not reviewed" }, reviewedIn: [] })),
    edges: [{ from: "first", to: "second", kind: "calls", remark: "Edge details" }],
    tours: [],
  };
  render!({ data: state });
  return { cy: graph.cy!, details, postMessage, render: render!, state };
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

it("right-clicks toggle only nodes in the displayed review scope without changing selection", async () => {
  const { cy, postMessage, render, state } = await setup();
  render({ data: { ...state, selectedNode: "first" } });
  postMessage.mockClear();
  cy.getElementById("second").emit("cxttapstart cxttap");
  expect(postMessage).toHaveBeenLastCalledWith({ type: "toggleReview", id: "second", tourId: undefined, flowRevision: state.flowRevision });

  render({
    data: {
      ...state,
      selectedNode: "first",
      tours: [{ id: "review", title: "Review tour", steps: ["first", "second"] }],
      current: { tourId: "review", index: 0 },
    },
  });
  cy.getElementById("second").emit("cxttapstart cxttap");
  cy.getElementById("repo:first").emit("cxttapstart cxttap");
  cy.edges().emit("cxttapstart cxttap");
  cy.emit("cxttapstart cxttap");
  expect(postMessage.mock.calls).toEqual([
    [{ type: "toggleReview", id: "second", tourId: undefined, flowRevision: state.flowRevision }],
    [{ type: "toggleReview", id: "second", tourId: "review", flowRevision: state.flowRevision }],
  ]);
  expect(cy.elements(".selected").map((node) => node.id())).toEqual(["first"]);
});

it("rejects queued review clicks after a flow switch or reload, then accepts a fresh click", async () => {
  const { cy, postMessage, render } = await setup();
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
  const deliverClick = () => receive(postMessage.mock.lastCall![0]);
  try {
    await session.load("first.flow.yaml");
    panel.show();
    await receive!({ type: "ready" });
    renderLatest();
    cy.getElementById(nodeId).emit("cxttapstart cxttap");

    await session.load("second.flow.yaml");
    await deliverClick();
    expect(review()).toBe("Not reviewed");
    expect(host.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Right-click the node again"));

    renderLatest();
    const node = cy.getElementById(nodeId);
    node.emit("cxttapstart");
    await session.reload();
    renderLatest();
    postMessage.mockClear();
    node.emit("cxttap");
    await deliverClick();
    expect(review()).toBe("Not reviewed");
    expect(values.size).toBe(0);
    expect(host.showErrorMessage).toHaveBeenCalledTimes(2);

    node.emit("cxttapstart cxttap");
    await deliverClick();
    expect(sent.mock.lastCall![0].nodes[0].reviewStates.review).toBe("Reviewed here");
    node.emit("cxttapstart cxttap");
    await deliverClick();
    expect(sent.mock.lastCall![0].nodes[0].reviewStates.review).toBe("Not reviewed");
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
