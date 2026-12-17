import { toolbarLuminance, toolbarTint } from "./toolbarTint";

const channels = (css) => css.match(/\d+/g).map((v) => v / 255);

describe("toolbarTint", () => {
  it("dims every bright colour below Safari's dark-mode limit", () => {
    for (let r = 0; r <= 1; r += 0.1) {
      for (let g = 0; g <= 1; g += 0.1) {
        for (let b = 0; b <= 1; b += 0.1) {
          expect(toolbarLuminance(channels(toolbarTint([r, g, b], true)))).toBeLessThan(0.5);
        }
      }
    }
  });

  it("leaves dark colours, and everything in light mode, alone", () => {
    expect(toolbarTint([0, 83 / 255, 226 / 255], true)).toBe("rgb(0, 83, 226)");
    expect(toolbarTint([0.8, 1, 0], false)).toBe("rgb(204, 255, 0)");
  });
});
