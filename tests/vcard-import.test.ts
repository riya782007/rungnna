import { describe, expect, it } from "vitest";
import { parseVcf, planContactImport, mobile10 } from "../src/lib/vcard-import";
import { newParty } from "../src/lib/billing";

/* Owner, 3 Dec 13:21 (voice): the phone's numbers, with address and PIN code, into the system for the tour. */
const file = [
  "BEGIN:VCARD", "VERSION:3.0", "FN:Sharma Bangles", "N:Bangles;Sharma;;;", "TEL;TYPE=CELL:+91 98110 12345",
  "ADR;TYPE=WORK:;;Shop 12\\, Main Bazar;Rohtak;Haryana;124001;India", "ORG:Sharma Traders", "END:VCARD",
  "BEGIN:VCARD", "VERSION:2.1", "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;=E0=A4=B0=E0=A4=BE=E0=A4=9C=E0=A5=82;;;",
  "TEL;CELL:098730 55555", "ADR;HOME:;;Near Bus Stand Karnal 132001;;;;", "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0", "FN:Office landline", "TEL:011-23456789", "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0", "FN:Old customer", "item1.TEL:9811012345", "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0", "FN:Known shop", "TEL:9999911111", "ADR:;;Gali 4;Jaipur;Rajasthan;302001;", "END:VCARD",
].join("\r\n");

describe("phone contacts into Customers", () => {
  it("reads names, mobiles, address and PIN from Google, iPhone and old Android exports", () => {
    const c = parseVcf(file);
    expect(c).toHaveLength(5);
    expect(c[0]).toMatchObject({ name: "Sharma Bangles", phones: ["+91 98110 12345"], address: "Shop 12, Main Bazar", city: "Rohtak", state: "Haryana", pin: "124001", org: "Sharma Traders" });
    expect(c[1]).toMatchObject({ name: "राजू", pin: "132001" });
    expect(mobile10("+91 98110 12345")).toBe("9811012345");
    expect(mobile10("098730 55555")).toBe("9873055555");
    expect(mobile10("011-23456789")).toBe("");
  });
  it("adds new numbers, fills only what a known customer is missing, and never overwrites", () => {
    const known = { ...newParty("KNOWN SHOP", "9999911111"), address: "Typed in shop", city: "", pin: "" };
    const plan = planContactImport(parseVcf(file), [known], newParty);
    expect(plan.add.map(p => [p.name, p.phone, p.pin])).toEqual([["SHARMA BANGLES", "9811012345", "124001"], ["राजू", "9873055555", "132001"]]);
    expect(plan.add[0].alt_name).toBe("SHARMA TRADERS");
    expect(plan.fill).toEqual([{ party: known, patch: { city: "JAIPUR", state: "Rajasthan", pin: "302001" } }]);
    expect(plan.skipped).toBe(1);   // the landline
    // the same mobile twice in the file is one customer
    expect(plan.add.filter(p => p.phone === "9811012345")).toHaveLength(1);
  });
});
