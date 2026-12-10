import { expect, it } from "vitest";
import { chooseDiffGroup } from "../src/placement.js";

const base = { activeHasGraph: true, hasOtherGroup: false, graphWidth: 1000, splitMinWidth: 1400 };

it("opens in the focused group when it does not hold the graph", () => {
  for (const mode of ["auto", "split", "overGraph"] as const) {
    expect(chooseDiffGroup({ ...base, mode, activeHasGraph: false })).toBe("active");
  }
});

it("auto splits beside a wide graph and covers a narrow one", () => {
  expect(chooseDiffGroup({ ...base, mode: "auto", graphWidth: 1800 })).toBe("beside");
  expect(chooseDiffGroup({ ...base, mode: "auto", graphWidth: 1400 })).toBe("beside");
  expect(chooseDiffGroup({ ...base, mode: "auto", graphWidth: 1399 })).toBe("graph");
  expect(chooseDiffGroup({ ...base, mode: "auto", graphWidth: undefined })).toBe("beside");
});

it("auto and split reuse an existing split; overGraph always covers the graph", () => {
  expect(chooseDiffGroup({ ...base, mode: "auto", hasOtherGroup: true })).toBe("other");
  expect(chooseDiffGroup({ ...base, mode: "split", hasOtherGroup: true })).toBe("other");
  expect(chooseDiffGroup({ ...base, mode: "split" })).toBe("beside");
  expect(chooseDiffGroup({ ...base, mode: "overGraph", hasOtherGroup: true, graphWidth: 3000 })).toBe("graph");
});
