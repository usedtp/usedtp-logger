import { crudDiff, crudProbe } from "./crud-probe.mjs";
import { items2014 } from "../rules2024.mjs";
import { planSwap } from "../swap2014.mjs";
import { MODULE_ID, getLogger, sandboxActors } from "./env.mjs";
import { savedPosition, isActiveGM, canSee, saveJSON, toGMs, gmIds, find2024 } from "../doors.mjs";
import { isItem2014 } from "../rules2024.mjs";

export async function kitSuite(t) {
  // The 2024 rules are the rule set (1.16.0). These two steps catch a world that would hand modules 2014 content.
  await t.step("World: dnd5e runs the 2024 rules (Rules Version setting is Modern)", async () => {
    if (game.system?.id !== "dnd5e") return t.notRun(`the game system is ${game.system?.id}, not dnd5e`);
    const version = game.settings.get("dnd5e", "rulesVersion");
    t.equal(version, "modern", "dnd5e's Rules Version setting (Configure Settings, D&D Fifth Edition). Legacy makes dnd5e itself use the 2014 rules");
  });

  await t.step("World: no item made for the 2014 rules on a player character (elsewhere: a logged warning)", async () => {
    if (game.system?.id !== "dnd5e") return t.notRun(`the game system is ${game.system?.id}, not dnd5e`);
    // Player characters are what is played with. Loot in the Items directory and NPC gear only get a warning (B118).
    const actors = Array.from(game.actors ?? []);
    const isPlayerCharacter = a => a.type === "character" && a.hasPlayerOwner;
    const found = items2014([], actors.filter(isPlayerCharacter), sandboxActors);
    const rest = items2014(game.items, actors.filter(a => !isPlayerCharacter(a)), sandboxActors);
    if (rest.length) getLogger(MODULE_ID).warn("items made for the 2014 rules outside player characters",
      { count: rest.length, items: rest.slice(0, 200) });
    // What UsedtpLogger.swap2014() would do, worked out on this world's real compendiums and changing nothing (1.17.5),
    // so the whisper shows the swap works before the GM runs it.
    let swap = "";
    if (found.length) {
      try {
        const plan = await planSwap(actors, game.packs, sandboxActors);
        const each = list => list.slice(0, 15).map(x => `${x.item.name}${x.pack ? ` from ${x.pack.collection}` : ""}`).join("; ") || "none";
        swap = `. UsedtpLogger.swap2014() would replace: ${each(plan.swaps)}; leave alone (no single 2024 version): ${each(plan.none)}`
          + (plan.unread.length ? `; compendiums not read: ${plan.unread.join("; ")}` : "");
      } catch (err) {
        swap = `. UsedtpLogger.swap2014() could not plan: ${err?.message ?? err}`;
      }
    }
    t.ok(!found.length, `${found.length} item(s) made for the 2014 rules (dnd5e source rules 2014), replace each with its 2024 version: `
      + `${found.slice(0, 15).join("; ")}${found.length > 15 ? `; and ${found.length - 15} more` : ""}${swap}`);
  });

  await t.scene();
  const actor = await t.actor({
    name: "Test Kit Fighter", type: "npc", prototypeToken: { actorLink: true },
    system: { attributes: { movement: { walk: 30 }, hp: { value: 10, max: 10 } } }
  });
  const tok = await t.token(actor, { x: 200, y: 300 });

  await t.step("Kit: where reads the stored position in grid squares", async () => {
    t.equal(t.where(tok), "Test Kit Fighter at 2,3 up 0", `where; _source ${JSON.stringify({ x: tok._source.x, y: tok._source.y })}`);
  });

  await t.step("Kit: settle after a move returns with the token shown where it is stored", async () => {
    await tok.update({ x: 600 });
    await t.settle(tok, { at: { col: 6, row: 3 } });
    t.equal(tok._source.x, 600, `stored x; ${t.where(tok)}`);
    t.equal(tok.x, 600, `shown x after settle (animation done); ${t.where(tok)}`);
  });

  // 1.17.0: the list form. The settle step above left the token at 6,3, so this also proves a step sends it home.
  const before = { log: [] };
  await t.check("Kit: t.check sends a token home, runs actions in order and waits for the result", {
    do: [
      async () => { before.log.push(`start ${tok._source.x / 100},${tok._source.y / 100}`); return tok.update({ x: 400 }); },
      async () => { before.log.push(`after move ${tok.x / 100}`); }
    ],
    expect: [
      [() => before.log[0] === "start 2,3", () => `the token was home (2,3) when the step began; log: ${before.log.join(" | ")}`],
      [() => before.log[1] === "after move 4", () => `the second action ran after the move had finished drawing; log: ${before.log.join(" | ")}`],
      [() => tok._source.x === 400 && tok.x === 400, () => `token stored and shown at 4,3; ${t.where(tok)}, shown x ${tok.x}`]
    ]
  });

  await t.check("Kit: t.check places a token with no animation and t.never sees nothing change", {
    place: [[tok, 1, 1]],
    expect: [[() => tok._source.x === 100 && tok._source.y === 100 && tok.x === 100 && tok.y === 100, () => `token at 1,1 stored and shown; ${t.where(tok)}, shown ${tok.x},${tok.y}`]],
    never: [[() => tok._source.x !== 100, () => `the token moved off 1,1: ${t.where(tok)}`, 500]]
  });

  // Doors (1.20.0): each door checked on real Foundry and dnd5e, where the Node tests can only follow the API pages.
  const door = {};
  await t.check("Doors: savedPosition gives where a moving token is saved, right after the update and before it is drawn there", {
    place: [[tok, 1, 1]],
    do: [async () => { await tok.update({ x: 900 }); door.saved = savedPosition(tok); door.drawn = tok.x; }],
    expect: [[() => door.saved?.x === 900 && door.saved?.y === 100, () => `saved ${JSON.stringify(door.saved)}; token x right after the update ${door.drawn}`]]
  });
  await t.check("Doors: isActiveGM and canSee answer for the GM running the self-test", {
    expect: [
      [() => isActiveGM() === true, () => `isActiveGM ${isActiveGM()}; active GM ${game.users.activeGM?.name ?? "none"}`],
      [() => typeof tok.object?.isVisible === "boolean" && canSee(tok) === true, () => `Token#isVisible ${tok.object?.isVisible}; canSee ${canSee(tok)}`]
    ]
  });
  await t.check("Doors: saveJSON makes its folder and saves a file the server lists", {
    do: [async () => {
      await saveJSON("usedtp-logs/usedtp-logger/door-check", "door-check.json", { at: Date.now() });
      const FP = foundry.applications.apps.FilePicker.implementation ?? foundry.applications.apps.FilePicker;
      door.files = (await FP.browse("data", "usedtp-logs/usedtp-logger/door-check")).files ?? [];
    }],
    expect: [[() => door.files.some(f => f.endsWith("/door-check.json")), () => `files listed: ${door.files.join(", ") || "none"}`]]
  });
  await t.check("Doors: toGMs makes a card only the GMs get, even from data that named another whisper", {
    do: [async () => {
      const player = game.users.find(u => !u.isGM);
      door.card = await ChatMessage.implementation.create(toGMs({ content: "<p>usedtp door check</p>", whisper: player ? [player.id] : [] }));
    }],
    expect: [[() => JSON.stringify([...(door.card?.whisper ?? [])].sort()) === JSON.stringify(gmIds().sort()), () => `whisper ${JSON.stringify(door.card?.whisper)}; GMs ${JSON.stringify(gmIds())}`]]
  });
  await t.check("Doors: find2024 finds the 2024 Dagger in dnd5e's 2024 equipment", {
    do: [async () => { door.torch = await find2024("Item", "Dagger"); }],
    expect: [[() => door.torch?.pack === "dnd5e.equipment24" && !isItem2014(door.torch), () => `found ${door.torch?.name ?? "nothing"} in ${door.torch?.pack ?? "no compendium"}, rules ${door.torch?.system?.source?.rules}`]]
  });

  await t.step("Kit: wallAt makes a wall at grid squares on the sandbox scene", async () => {
    const wall = await t.wallAt(4, 2, 4, 5, { sight: 0, light: 0 });
    t.ok(t.sceneDoc.walls.has(wall.id), `wall ${wall?.id} on the sandbox scene`);
    t.equal(JSON.stringify(Array.from(wall.c)), "[400,200,400,500]", "wall coordinates");
    t.equal(wall.sight, 0, "sight blocking off as asked");
    await wall.delete();
  });

  await t.step("Kit: effectOn adds an effect; dropEffects removes only the matching one", async () => {
    const mark = await t.effectOn(actor, { name: "Test Kit Mark", img: "icons/svg/aura.svg" });
    const keep = await t.effectOn(actor, { name: "Test Kit Keep", img: "icons/svg/aura.svg" });
    t.ok(actor.effects.has(mark.id), `Mark on the actor; effects: ${Array.from(actor.effects, e => e.name).join(", ")}`);
    t.equal(await t.dropEffects(actor, e => e.name === "Test Kit Mark"), 1, "matched");
    t.ok(!actor.effects.has(mark.id), `Mark gone; effects: ${Array.from(actor.effects, e => e.name).join(", ")}`);
    t.ok(actor.effects.has(keep.id), "Keep still there");
    await t.dropEffects(actor);
    t.equal(actor.effects.size, 0, "all gone");
  });

  await t.step("Kit: create, update with -= and delete fire the hooks the test kit fires (kit contract)", async () => {
    const got = await crudProbe(actor);
    const diff = crudDiff(got);
    t.ok(diff.length === 0, `Foundry differs from the test kit: ${diff.join("; ")}`);
  });

  let card = null;
  await t.step("Kit: newCard finds a card posted after the snapshot and lists new cards when it does not", async () => {
    const before = t.messageIds();
    const made = await ChatMessage.implementation.create({
      content: `<p>usedtp kit check</p><button type="button" data-action="usedtp-kit-press">Kit</button>`,
      speaker: ChatMessage.implementation.getSpeaker({ actor })
    });
    card = await t.newCard(before, m => m.content?.includes("usedtp kit check"), { what: "kit card" });
    t.equal(card.id, made.id, "the card just posted");
    let error = null;
    try { await t.newCard(before, () => false, { what: "nothing", timeout: 500 }); } catch (err) { error = err; }
    t.ok(error && /new cards: (?!none)/.test(error.message), `timeout lists the new card: ${error?.message}`);
  });

  await t.step("Kit: cardButton presses a visible button on that card", async () => {
    t.ok(card, "card from the step before");
    const heard = [];
    const onClick = e => { if (e.target?.closest?.(`[data-message-id="${card.id}"] [data-action="usedtp-kit-press"]`)) heard.push(e.target); };
    document.addEventListener("click", onClick, true);
    try {
      const button = await t.cardButton(card, "usedtp-kit-press");
      t.equal(button.closest("[data-message-id]")?.dataset.messageId, card.id, "the button on this card");
      await t.until(() => heard.length, "the click to reach the page");
      t.equal(heard.length, 1, "one click");
    } finally {
      document.removeEventListener("click", onClick, true);
    }
  });

  await t.step("Kit: press clicks the visible button and refuses a hidden one", async () => {
    const box = document.createElement("div");
    box.innerHTML = `<button type="button" data-usedtp-kit="b" style="display:none">hidden</button><button type="button" data-usedtp-kit="b">shown</button>`;
    document.body.append(box);
    const [hidden, shown] = box.querySelectorAll("button");
    const clicks = { hidden: 0, shown: 0 };
    hidden.addEventListener("click", () => clicks.hidden++);
    shown.addEventListener("click", () => clicks.shown++);
    try {
      t.equal(await t.press(`[data-usedtp-kit="b"]`), shown, "the visible button");
      t.equal(clicks.shown, 1, "visible clicked");
      t.equal(clicks.hidden, 0, "hidden not clicked");
      shown.style.display = "none";
      let error = null;
      try { await t.press(`[data-usedtp-kit="b"]`, { timeout: 500 }); } catch (err) { error = err; }
      t.ok(error && /2 hidden/.test(error.message), `refused with a reason: ${error?.message}`);
      t.equal(clicks.shown + clicks.hidden, 1, "no click while hidden");
    } finally {
      box.remove();
    }
  });

  await t.step("Kit: useActivity finds the Dagger attack by name and posts its usage card", async () => {
    await t.items(actor, "dnd5e.equipment24", ["Dagger"]);
    const result = await t.useActivity(actor, "Dagger", "attack");
    t.ok(result?.message?.id, `usage card; result keys: ${Object.keys(result ?? {}).join(", ") || "none"}`);
    t.ok(game.messages.has(result.message.id), "usage card in chat");
    let error = null;
    try { await t.useActivity(actor, "Dagger", "no such activity"); } catch (err) { error = err; }
    t.ok(error && /attack/.test(error.message), `missing activity lists what the item has: ${error?.message}`);
  });

  await t.step("Run flag: the scene, the actor and a card made during the run carry this run's id", async () => {
    t.ok(t.runId, "the run has an id");
    t.equal(t.sceneDoc.getFlag("usedtp-logger", "run"), t.runId, "scene flag");
    t.equal(actor.getFlag("usedtp-logger", "run"), t.runId, "actor flag");
    t.ok(card, "card from the newCard step");
    t.equal(game.messages.get(card.id)?.getFlag("usedtp-logger", "run"), t.runId, "card flag, set before the card was saved");
  });

  await t.feature("kit-parts", async () => {
    await t.step("Parts: a check inside a feature", async () => { t.ok(t.parts, "the run keeps parts"); });
  });
  await t.step("Parts: the saved parts file can be read back from the server", async () => {
    const res = await fetch("/usedtp-logs/selftest/usedtp-logger-parts.json", { cache: "no-store" });
    t.equal(res.status, 200, "parts file served");
    const saved = await res.json();
    t.equal(saved.kind, t.parts.kind, "kind");
    t.equal(saved.sha, t.parts.sha, "commit");
    // A resumed kit-parts uploads nothing; otherwise the file must be the one this run wrote, not an older one.
    if (!t.resumed.includes("kit-parts")) t.equal(saved.runId, t.runId, "written by this run");
    t.equal(saved.parts?.["kit-parts"]?.passed, 1, `kit-parts part: ${JSON.stringify(saved.parts)}`);
    t.equal(saved.parts?.["kit-parts"]?.failed, 0, "no failure in it");
  });

  await t.step("Viewer: 60 entries scroll, and both export buttons are there (B29)", async () => {
    const { LogViewer } = await import("../reports-app.mjs"); // this copy's own class, so a dry run tests the branch
    const view = new LogViewer();
    view.entries = Array.from({ length: 60 }, (_, i) => ({ id: `kit-${i}`, t: new Date(1e12 + i * 1000).toISOString(), level: "error", module: "kit", msg: `Kit entry ${i}` }));
    view.status = {};
    view.kind = "everything";
    try {
      await view.render(true);
      await t.until(() => view.element?.querySelectorAll(".ul-card").length === 60, "60 cards drawn");
      const content = view.element.querySelector(".window-content");
      // asserts: styles/usedtp-logger.css:2 (.usedtp-logger-viewer .window-content overflow-y: auto). Without it Foundry gives overflow hidden here (read live 2026-12-06: scrollHeight 32321, clientHeight 602, overflow hidden), so this fails without the fix.
      t.equal(getComputedStyle(content).overflowY, "auto", "window content overflow-y");
      content.scrollTop = 50;
      t.ok(content.scrollTop > 0, `content scrolled (scrollTop ${content.scrollTop}, scrollHeight ${content.scrollHeight}, clientHeight ${content.clientHeight})`);
      const labels = Array.from(view.element.querySelectorAll(".ul-bar button"), b => b.textContent.trim());
      // asserts: scripts/reports-app.mjs:121-122 (button(loc("export")), button(loc("exportText")) in _renderHTML)
      t.ok(labels.includes(game.i18n.localize("USEDTPLOG.viewer.export")), `Export JSON button; bar has ${labels.join(" | ")}`);
      t.ok(labels.includes(game.i18n.localize("USEDTPLOG.viewer.exportText")), `Export text button; bar has ${labels.join(" | ")}`);
    } finally {
      await view.close();
    }
  });
}

/** Ready hook: run pending suites once modules have registered. */
