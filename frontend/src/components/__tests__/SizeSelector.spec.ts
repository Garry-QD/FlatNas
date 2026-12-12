import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import SizeSelector from "../SizeSelector.vue";

describe("SizeSelector", () => {
  it("disables cells smaller than minCols / minRows and allows valid sizes", async () => {
    const wrapper = mount(SizeSelector, {
      props: {
        currentCol: 1,
        currentRow: 2,
        minCols: 1,
        minRows: 2,
        maxCols: 4,
        maxRows: 4,
      },
      global: {
        stubs: { Teleport: true },
      },
    });

    const cells = wrapper.findAll(".grid > div");
    // Index 0 -> c=0.5, r=0.5 (disabled)
    expect(cells[0]!.classes()).toContain("cursor-not-allowed");
    // Index 9 -> c=1, r=1 (disabled since minRows=2)
    expect(cells[9]!.classes()).toContain("cursor-not-allowed");
    // Index 25 -> c=1, r=2 (enabled minimum!)
    expect(cells[25]!.classes()).toContain("cursor-pointer");

    await cells[9]!.trigger("click");
    expect(wrapper.emitted("select")).toBeUndefined();

    await cells[25]!.trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual([{ colSpan: 1, rowSpan: 2 }]);
  });
});
