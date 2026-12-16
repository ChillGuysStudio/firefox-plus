/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

const { buildSelectPrompt, parseSelectReply, describeSelection } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/nativechat/NativeChatSelect.sys.mjs"
  );

const choices = [
  { id: "F1", kind: "text", label: "Search" },
  { id: "F2", kind: "toggle", label: "Paris", checked: false },
  { id: "F3", kind: "toggle", label: "Rome", checked: true },
  { id: "F4", kind: "toggle", label: "Pacific", multiple: true },
  { id: "F5", kind: "select", label: "Continent", options: ["Europe", "Asia"] },
];

add_task(function test_prompt() {
  const prompt = buildSelectPrompt(choices);
  for (const line of [
    'F1: text field "Search"',
    'F2: option "Paris"',
    'F3: option "Rome" (currently on)',
    'F4: checkbox "Pacific"',
    'F5: dropdown "Continent" with the options a) Europe, b) Asia',
  ]) {
    Assert.ok(prompt.includes(line), line);
  }
  Assert.ok(buildSelectPrompt([]).includes("no answer controls"));
});

add_task(function test_reply() {
  const parsed = parseSelectReply(
    'Sure:\n```json\n{"answer": "Paris", "select": ["F2", "F2", "F5", "F9"], "type": {"F1": 42, "F2": "x"}, "choose": {"F5": "Asia"}}\n```',
    choices
  );
  Assert.deepEqual(parsed, {
    answer: "Paris",
    select: ["F2"],
    type: { F1: "42" },
    choose: { F5: 1 },
  });
  Assert.deepEqual(describeSelection(["F2", "F1", "F5"], choices, parsed), [
    "Paris",
    "Search: 42",
    "Continent: Asia",
  ]);
  Assert.equal(
    parseSelectReply('{"choose": {"F5": "a)"}}', choices).choose.F5,
    0
  );
  Assert.deepEqual(parseSelectReply("C", choices), {
    answer: "C",
    select: [],
    type: {},
    choose: {},
  });
});
