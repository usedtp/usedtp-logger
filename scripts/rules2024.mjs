/**
 * The 2024 rules (2024 PHB, DMG and Monster Manual) are the rule set for every usedtp module.
 * dnd5e ships the 2014 rules (SRD 5.1) and the 2024 rules (SRD 5.2) side by side: its 2024 compendiums are the
 * ones whose name ends in "24" (dnd5e.spells24, dnd5e.equipment24, dnd5e.actors24, ...). Every other dnd5e
 * compendium (dnd5e.spells, dnd5e.monsters, dnd5e.classfeatures, ...) is 2014 content and must never be used.
 * Pure: no Foundry objects, so ci/rules-2014.mjs and the self-test kit share it.
 */

/**
 * dnd5e's 2014 compendiums (dnd5e 6.1.2 system.json: flags.dnd5e.rulesVersion "legacy", sourceBook "SRD 5.1", plus the
 * SRD 5.1 rules journal and tables). Its 2024 ones are content24, classes24, origins24, feats24, spells24,
 * equipment24, tables24, actors24 and monsterfeatures24 ("modern", "SRD 5.2"). dnd5e.effects is neither.
 */
export const DND5E_2014_PACKS = Object.freeze([
  "heroes", "monsters", "items", "tradegoods", "spells", "backgrounds", "classes", "subclasses",
  "classfeatures", "races", "monsterfeatures", "rules", "tables"
]);

/** A pack's id and its dnd5e rules flag, from a pack object or a bare id string. */
function packInfo(pack) {
  if (typeof pack === "string" || pack == null) return { id: String(pack ?? ""), rules: null };
  const meta = pack.metadata ?? {};
  return { id: String(pack.collection ?? meta.id ?? ""), rules: meta.flags?.dnd5e?.rulesVersion ?? null };
}

/**
 * 2014 content: a compendium flagged rulesVersion "legacy" (dnd5e and premium modules set it), or one of dnd5e's
 * own 2014 compendiums by id. Takes a pack or its id.
 */
export function isPack2014(pack) {
  const { id, rules } = packInfo(pack);
  if (rules) return rules === "legacy";
  const m = /^dnd5e\.([\w-]+)$/.exec(id);
  return !!m && DND5E_2014_PACKS.includes(m[1]);
}

/** 2024 content: flagged rulesVersion "modern", or one of dnd5e's own compendiums whose name ends in 24. */
export function isPack2024(pack) {
  const { id, rules } = packInfo(pack);
  if (rules) return rules === "modern";
  return /^dnd5e\.[\w-]+24$/.test(id);
}

/** An item made for the 2014 rules: dnd5e stamps system.source.rules "2014" or "2024" on every item. */
export function isItem2014(item) {
  const rules = item?.system?.source?.rules ?? item?._source?.system?.source?.rules;
  return String(rules ?? "") === "2014";
}

/** Only dnd5e's 2024 compendiums, of one document type ("Item", "Actor", ...) when given. */
export function packs2024(packs, documentName = null) {
  return Array.from(packs ?? []).filter(p => isPack2024(p) && (!documentName || (p.documentName ?? p.metadata?.type) === documentName));
}

/** Does an index entry's name match? A string matches exactly, a RegExp by test. */
export function nameMatches(name, wanted) {
  return wanted instanceof RegExp ? wanted.test(String(name ?? "")) : name === wanted;
}

/**
 * Items made for the 2014 rules among world items and actors' items, as "Item name (on Actor name)" lines.
 * `skip` is a set of actor ids to leave out (the self-test's own sandbox actors).
 */
export function items2014(items, actors, skip = new Set()) {
  const out = [];
  for (const i of Array.from(items ?? [])) if (isItem2014(i)) out.push(`${i.name} (world item)`);
  for (const a of Array.from(actors ?? [])) {
    if (skip.has(a.id)) continue;
    for (const i of Array.from(a.items ?? [])) if (isItem2014(i)) out.push(`${i.name} (on ${a.name})`);
  }
  return out;
}
