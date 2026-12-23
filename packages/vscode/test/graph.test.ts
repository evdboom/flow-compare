import { afterEach, expect, it, vi } from "vitest";
import type cytoscape from "cytoscape";
import type { GraphState } from "../src/graph";

const graph = vi.hoisted(() => ({ cy: undefined as cytoscape.Core | undefined }));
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
  const postMessage = vi.fn();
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
    title: "Review",
    multiRepo: true,
    nodes: ["first", "second"].map((id) => ({ id, repo: id, label: id, file: `${id}.ts`, remark: `${id} details`, reviewStates: { "": "Not reviewed" }, reviewedIn: [] })),
    edges: [{ from: "first", to: "second", kind: "calls", remark: "Edge details" }],
    tours: [],
  };
  render!({ data: state });
  return { cy: graph.cy!, details, postMessage, render: render!, state };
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
  cy.getElementById("second").emit("cxttap");
  expect(postMessage).toHaveBeenLastCalledWith({ type: "toggleReview", id: "second", tourId: undefined });

  render({
    data: {
      ...state,
      selectedNode: "first",
      tours: [{ id: "review", title: "Review tour", steps: ["first", "second"] }],
      current: { tourId: "review", index: 0 },
    },
  });
  cy.getElementById("second").emit("cxttap");
  cy.getElementById("repo:first").emit("cxttap");
  cy.edges().emit("cxttap");
  cy.emit("cxttap");
  expect(postMessage.mock.calls).toEqual([
    [{ type: "toggleReview", id: "second", tourId: undefined }],
    [{ type: "toggleReview", id: "second", tourId: "review" }],
  ]);
  expect(cy.elements(".selected").map((node) => node.id())).toEqual(["first"]);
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
