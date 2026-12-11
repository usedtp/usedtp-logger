/**
 * Create, update with "-=" and delete one embedded Item, recording which hooks fire and what the item holds.
 * The live self-test runs it on real Foundry, tests/kit-contract.test.mjs on the test kit (installWorld);
 * both compare the result with CRUD_EXPECTED, so a difference between the kit and Foundry fails one of them.
 */
const SCOPE = "usedtp-logger";
export const CRUD_HOOKS = ["preCreateItem", "createItem", "preUpdateItem", "updateItem", "preDeleteItem", "deleteItem"];

export const CRUD_EXPECTED = {
  created: CRUD_HOOKS.slice(0, 2),
  afterCreate: { name: "Crud Probe", probe: { a: 1, b: 2 }, idInToObject: true },
  updated: CRUD_HOOKS.slice(2, 4),
  updateChanged: { "-=a": null, c: 3 },
  afterUpdate: { b: 2, c: 3 },
  noChange: { fired: [], returned: "undefined" },
  deleted: CRUD_HOOKS.slice(4),
  gone: true
};

/** @param {Actor} actor an actor the current user owns @returns {Promise<typeof CRUD_EXPECTED>} */
export async function crudProbe(actor) {
  let fired = [];
  const changed = [];
  const ids = CRUD_HOOKS.map(h => [h, Hooks.on(h, (doc, changes) => {
    if (doc.parent !== actor || doc.name !== "Crud Probe") return;
    fired.push(h);
    if (h === "updateItem") changed.push(foundry.utils.deepClone(changes?.flags?.[SCOPE]?.probe ?? null));
  })]);
  const take = () => { const f = fired; fired = []; return f; };
  try {
    const [item] = await actor.createEmbeddedDocuments("Item", [{ name: "Crud Probe", type: "loot", flags: { [SCOPE]: { probe: { a: 1, b: 2 } } } }]);
    const created = take();
    const afterCreate = { name: item.name, probe: { ...item.flags[SCOPE]?.probe }, idInToObject: item.toObject()._id === item.id };
    await item.update({ [`flags.${SCOPE}.probe.-=a`]: null, [`flags.${SCOPE}.probe.c`]: 3 });
    const updated = take();
    const afterUpdate = { ...item.flags[SCOPE]?.probe };
    const same = await item.update({ [`flags.${SCOPE}.probe.c`]: 3 });
    const noChange = { fired: take(), returned: same === undefined ? "undefined" : same === item ? "the item" : typeof same };
    await item.delete();
    return { created, afterCreate, updated, updateChanged: changed[0] ?? null, afterUpdate, noChange, deleted: take(), gone: !actor.items.has(item.id) };
  } finally {
    for (const [h, id] of ids) Hooks.off(h, id);
  }
}

/** Lines naming each field where `got` differs from CRUD_EXPECTED; empty when they match. */
export function crudDiff(got) {
  return Object.keys(CRUD_EXPECTED)
    .filter(k => JSON.stringify(got?.[k]) !== JSON.stringify(CRUD_EXPECTED[k]))
    .map(k => `${k}: expected ${JSON.stringify(CRUD_EXPECTED[k])}, got ${JSON.stringify(got?.[k])}`);
}
