import { afterEach, expect, it, vi } from "vitest";
import type cytoscape from "cytoscape";
import type { GraphState } from "../src/graph";

const graph = vi.hoisted(() => ({ cy: undefined as cytoscape.Core | undefined }));
vi.mock("cytoscape", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof cytoscape }>();
  const create = Object.assign(() => {
    const cy = actual.default({ headless: true });
    const layout = cy.layout.bind(cy);
    vi.spyOn(cy, "layout").mockImplementation(() => layout({ name: "preset" }));
    graph.cy = cy;
    return cy;
  }, { use: vi.fn() });
  return { default: create };
});

class Element {
  textContent = "";
  className = "";
  value = "";
  clientWidth = 1000;
  clientHeight = 600;
  children: Element[] = [];
  replaceChildren(...children: Element[]) { this.children = children; }
  appendChild(child: Element) { this.children.push(child); }
  append(..._children: unknown[]) {}
  addEventListener() {}
}

afterEach(() => {
  graph.cy?.destroy();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("selects on tap, opens only on double-tap, and keeps selected details across edge hover", async () => {
  const elements = new Map(["graph", "title", "tour", "details", "layout"].map((id) => [id, new Element()]));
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
    multiRepo: false,
    nodes: ["first", "second"].map((id) => ({ id, repo: "app", label: id, file: `${id}.ts`, remark: `${id} details`, reviewStates: { "": "Not reviewed" }, reviewedIn: [] })),
    edges: [{ from: "first", to: "second", kind: "calls", remark: "Edge details" }],
    tours: [],
  };
  render!({ data: state });
  const cy = graph.cy!;
  const center = vi.spyOn(cy, "center");
  postMessage.mockClear();
  cy.getElementById("first").emit("tap");
  expect(postMessage.mock.calls).toEqual([[{ type: "select", id: "first", tourId: undefined }]]);
  expect(cy.nodes(":selected").map((node) => node.id())).toEqual(["first"]);
  const details = elements.get("details")!;
  expect(details.children.some((element) => element.textContent === "first details")).toBe(true);
  const selectedDetails = details.children;
  cy.edges().emit("mouseover");
  expect(details.children).toBe(selectedDetails);
  expect(details.textContent).not.toContain("Edge details");
  render!({ data: { ...state, selectedNode: "first" } });
  expect(center).not.toHaveBeenCalled(); // Keep the node under the pointer for the second click.
  cy.getElementById("first").emit("dbltap");
  expect(postMessage).toHaveBeenLastCalledWith({ type: "open", id: "first", tourId: undefined });
  render!({ data: { ...state, selectedNode: "first", focusSelection: true } });
  expect(center).toHaveBeenCalledWith(cy.getElementById("first"));
  center.mockClear();
  render!({ data: { ...state, selectedNode: "second" } });
  expect(cy.nodes(":selected").map((node) => node.id())).toEqual(["second"]);
  expect(center).toHaveBeenCalled();
  expect(details.children.some((element) => element.textContent === "second details")).toBe(true);

  const tourState: GraphState = {
    ...state,
    selectedNode: "first",
    tours: [{ id: "repeat", title: "Repeated step", steps: ["first", "first", "second"] }],
    current: { tourId: "repeat", index: 0 },
  };
  render!({ data: tourState });
  cy.emit("tap");
  expect(cy.nodes(":selected").length).toBe(0);
  cy.edges().emit("mouseover");
  expect(details.textContent).toContain("Edge details");
  render!({ data: { ...tourState, current: { tourId: "repeat", index: 1 } } });
  expect(cy.nodes(":selected").map((node) => node.id())).toEqual(["first"]);
  expect(details.children.some((element) => element.textContent === "first details")).toBe(true);
});
