import { describe, expect, it, vi } from "vitest";
import cytoscape from "cytoscape";
import { focusNode, focusTourStep, preserveViewportOnResize } from "../media/graph-focus";

describe("graph tour focus", () => {
  function graph() {
    const cy = cytoscape({ headless: true, elements: [{ data: { id: "first" } }, { data: { id: "second" } }] });
    const center = vi.spyOn(cy, "center");
    const zoom = vi.spyOn(cy, "zoom");
    return { cy, center, zoom };
  }

  const tours = [{ id: "route", steps: ["first", "second"] }];

  it("centers a clicked node even when it is already the active step", () => {
    const { cy, center } = graph();
    focusNode(cy, "first");
    focusNode(cy, "first");
    expect(center).toHaveBeenCalledTimes(2);
    expect(center).toHaveBeenLastCalledWith(cy.getElementById("first"));
  });

  it("selects a clicked node without a tour and moves selection to the next click", () => {
    const { cy } = graph();
    focusNode(cy, "first");
    expect(cy.nodes(":selected").map((n) => n.id())).toEqual(["first"]);
    focusNode(cy, "second");
    expect(cy.nodes(":selected").map((n) => n.id())).toEqual(["second"]);
    focusNode(cy, "missing");
    expect(cy.nodes(":selected").map((n) => n.id())).toEqual(["second"]);
  });

  it("centers a new step and increases a tiny zoom", () => {
    const { cy, center, zoom } = graph();
    cy.zoom(0.1);
    zoom.mockClear();
    expect(focusTourStep(cy, tours, { tourId: "route", index: 1 }, { tourId: "route", index: 0 })).toBe("second");
    expect(zoom).toHaveBeenCalledWith(0.8);
    expect(center).toHaveBeenCalledWith(cy.getElementById("second"));
    expect(cy.nodes(":selected").map((n) => n.id())).toEqual(["second"]);
  });

  it("keeps the existing zoom when already readable", () => {
    const { cy, center, zoom } = graph();
    cy.zoom(1.5);
    zoom.mockClear();
    focusTourStep(cy, tours, { tourId: "route", index: 0 });
    expect(zoom).not.toHaveBeenCalledWith(expect.any(Number));
    expect(center).toHaveBeenCalledWith(cy.getElementById("first"));
  });

  it("does not move the viewport on an unchanged, absent or invalid step", () => {
    const { cy, center } = graph();
    focusTourStep(cy, tours, { tourId: "route", index: 0 }, { tourId: "route", index: 0 });
    focusTourStep(cy, tours, undefined);
    focusTourStep(cy, tours, { tourId: "route", index: 9 });
    focusTourStep(cy, [{ id: "route", steps: ["missing"] }], { tourId: "route", index: 0 });
    expect(center).not.toHaveBeenCalled();
  });

  it("keeps the viewport center on resize without changing zoom", () => {
    const { cy } = graph();
    cy.zoom(1.5);
    cy.pan({ x: 10, y: 20 });
    preserveViewportOnResize(cy, { width: 300, height: 400 }, { width: 700, height: 500 });
    expect(cy.pan()).toEqual({ x: 210, y: 70 });
    expect(cy.zoom()).toBe(1.5);
  });

  it("does not move the viewport when the container is hidden", () => {
    const { cy } = graph();
    cy.pan({ x: 10, y: 20 });
    preserveViewportOnResize(cy, { width: 300, height: 400 }, { width: 0, height: 0 });
    expect(cy.pan()).toEqual({ x: 10, y: 20 });
  });
});
