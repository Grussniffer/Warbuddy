import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src/userscript.js", import.meta.url), "utf8");
const finder = source.slice(source.indexOf("  function findAttackFinishChoices("), source.indexOf("  function attackTargetLabelsContainer("));
const element = parentElement => ({
  parentElement,
  contains(target) {
    for (let node = target; node; node = node.parentElement) if (node === this) return true;
    return false;
  },
});

function row(labels) {
  const wrapper = element(null);
  const group = element(wrapper);
  const buttons = labels.map(label => ({
    ...element(element(group)), textContent: "", ...label,
    getAttribute(key) { return this[key] ?? null; },
    querySelector() { return this.caption ?? null; },
    matches() { return !!this.disabled; },
    closest() { return this.hidden ? this : null; },
    getClientRects() { return [{}]; },
    checkVisibility() { return !this.invisible; },
  }));
  group.querySelectorAll = wrapper.querySelectorAll = () => buttons;
  return { wrapper, group, buttons };
}

function find(groups = [], wrappers = []) {
  const document = { querySelectorAll: selector => selector.includes("dialogButtons") ? groups : wrappers };
  return runInNewContext(finder + "\nfindAttackFinishChoices()", { document });
}

test("mounts before the common row with nested controls and exact finishing labels", () => {
  const { group, wrapper } = row([{ textContent: " Leave (30s) ", caption: { textContent: "leave" } }, { "aria-label": "Mug" }, { value: "Hospitalise" }]);
  for (const mount of [find([group], [wrapper]), find([], [wrapper])]) {
    assert.equal(mount.parent, wrapper);
    assert.equal(mount.before, group);
  }
});

test("requires the complete, visible set and at least one enabled finishing action", () => {
  const { group, buttons } = row([{ textContent: "Leave" }, { title: "Mug" }, { textContent: "Hospitalize" }]);
  buttons[1].disabled = true;
  assert.equal(find([group]).before, group);
  buttons.forEach(button => { button.disabled = true; });
  assert.equal(find([group]), null);
  buttons[1].disabled = false;
  buttons[0].hidden = true;
  assert.equal(find([group]), null);
  buttons[0].hidden = false;
  buttons[0].invisible = true;
  assert.equal(find([group]), null);
  assert.equal(find([row([{ textContent: "Leave this page" }, { textContent: "Mugged" }, { textContent: "Hospitalized" }]).group]), null);
});

test("two visible finish groups cannot identify which decision is current", () => {
  const labels = ["Leave", "Mug", "Hospitalize"].map(textContent => ({ textContent }));
  assert.equal(find([row(labels).group, row(labels).group]), null);
});
