import { describe, expect, it } from "vitest";
import { defaultRoles, migrateRoles, roleFits } from "./roles";

const batch = " Check each finished piece once on its own";

describe("manager guidance: deliver in batches", () => {
  it("tells a fresh install to check each piece once and deliver tested batches", () => {
    expect(defaultRoles.manager).toContain(
      "Check each finished piece once on its own",
    );
    expect(defaultRoles.manager).toContain(
      "keep the last version to go back to",
    );
    expect(defaultRoles.manager).toContain(
      "A piece that breaks the batch comes out; the rest still goes.",
    );
    expect(roleFits(defaultRoles.manager)).toBe(true);
  });

  it("updates the guidance saved before batches to the new words", () => {
    const before = defaultRoles.manager.slice(
      0,
      defaultRoles.manager.indexOf(batch),
    );
    expect(before).toContain(
      "Work alone only on one small step or final checks.",
    );
    expect(migrateRoles({ ...defaultRoles, manager: before }).manager).toBe(
      defaultRoles.manager,
    );
    const base = defaultRoles.manager.slice(
      0,
      defaultRoles.manager.indexOf(" When your area has"),
    );
    const older = `${base} Split big work into helpers at once. Work alone only on a small step or final checks.`;
    expect(migrateRoles({ ...defaultRoles, manager: older }).manager).toBe(
      defaultRoles.manager,
    );
  });

  it("keeps queued helpers assigned until there is room, including on existing installs", () => {
    const previous = defaultRoles.manager.replace(
      " Leave queued helpers waiting for room; never do their work yourself.",
      "",
    );
    expect(defaultRoles.manager).toContain(
      "Leave queued helpers waiting for room; never do their work yourself.",
    );
    expect(migrateRoles({ ...defaultRoles, manager: previous }).manager).toBe(
      defaultRoles.manager,
    );
  });

  it("keeps a manager guidance the person wrote", () => {
    const own = "My own words for managers.";
    expect(migrateRoles({ ...defaultRoles, manager: own }).manager).toBe(own);
  });
});
