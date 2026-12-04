import { describe, expect, it, vi } from "vitest";
import cytoscape from "cytoscape";
import { focusNode, focusTourStep } from "../media/graph-focus";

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

  it("centers a new step and increases a tiny zoom", () => {
    const { cy, center, zoom } = graph();
    cy.zoom(0.1);
    zoom.mockClear();
    focusTourStep(cy, tours, { tourId: "route", index: 1 }, { tourId: "route", index: 0 });
    expect(zoom).toHaveBeenCalledWith(0.8);
    expect(center).toHaveBeenCalledWith(cy.getElementById("second"));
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
});
