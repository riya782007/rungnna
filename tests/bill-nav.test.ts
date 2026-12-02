import { describe, expect, it } from "vitest";
import { saleLevel, neighbours } from "../src/lib/bill-nav";

describe("bill register (owner, 2 Dec)", () => {
  it("splits retail from wholesale; dealer and unset count as wholesale", () => {
    expect(saleLevel({ price_level: "retail" })).toBe("retail");
    expect(saleLevel({ price_level: "wholesale" })).toBe("wholesale");
    expect(saleLevel({ price_level: "dealer" })).toBe("wholesale");
    expect(saleLevel({})).toBe("wholesale");
  });
  it("steps to the previous (older) and next (newer) bill of the list shown, newest first", () => {
    const ids = ["c", "b", "a"];
    expect(neighbours(ids, "b")).toEqual({ newer: "c", older: "a" });
    expect(neighbours(ids, "c")).toEqual({ newer: undefined, older: "b" });
    expect(neighbours(ids, "a")).toEqual({ newer: "b", older: undefined });
    expect(neighbours(ids, "x")).toEqual({});
  });
});
