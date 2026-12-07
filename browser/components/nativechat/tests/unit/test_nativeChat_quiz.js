/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

const {
  buildQuizPrompt,
  describeAnswers,
  extractJSON,
  optionKey,
  parseQuizReply,
  solveQuestion,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatQuiz.sys.mjs"
);

const question = (fields, extra = {}) => ({
  key: "question-1-2",
  number: "1",
  qtype: "multichoice",
  text: "Question text [F1]",
  fields,
  groups: {},
  image: null,
  ...extra,
});

const capitals = question([
  {
    id: "F1",
    kind: "choice",
    options: ["Melbourne", "Sydney", "Perth", "Canberra"],
  },
]);

add_task(function test_option_keys() {
  Assert.deepEqual(
    [0, 1, 25, 26, 27, 51, 52].map(optionKey),
    ["a", "b", "z", "aa", "ab", "az", "ba"],
    "Options are keyed by letters"
  );
});

add_task(function test_prompt() {
  const prompt = buildQuizPrompt(
    question(
      [
        { id: "F1", kind: "drop", group: "1", zone: true },
        {
          id: "F2",
          kind: "points",
          label: "OU",
          max: 1,
          width: 600,
          height: 400,
        },
        {
          id: "F3",
          kind: "select",
          label: "France",
          options: ["Paris", "Ottawa"],
        },
        { id: "F4", kind: "text", numeric: true },
      ],
      {
        qtype: "ddimageortext",
        groups: {
          1: [
            { choice: 1, text: "island arc" },
            { choice: 2, text: "ridge" },
          ],
        },
        image: { zones: [{ label: "F1" }], grid: {} },
      }
    )
  );
  for (const expected of [
    "Question 1 (drag and drop onto image)",
    "F1: drop, the zone labelled F1 on the image, one item from group 1 (a, b)",
    'F2: points, exactly 1 marker labelled "OU" on the image (600 x 400 pixels)',
    'F3: select for "France"',
    "  b. Ottawa",
    "F4: text, a number",
    "    a. island arc",
    "Drop zones are labelled",
    "A coordinate grid",
  ]) {
    Assert.ok(prompt.includes(expected), `The prompt includes ${expected}`);
  }
});

add_task(function test_extract_json() {
  Assert.deepEqual(extractJSON('{"answers":{"F1":"d"}}'), {
    answers: { F1: "d" },
  });
  Assert.deepEqual(
    extractJSON('Sure.\n```json\n{"answers": {"F1": "d",},}\n```\nDone.'),
    { answers: { F1: "d" } },
    "Code fences, surrounding text and trailing commas are tolerated"
  );
  Assert.deepEqual(
    extractJSON('Field {F1} gets {"answers":{"F1":"a"}}'),
    { answers: { F1: "a" } },
    "Braces in prose before the object are skipped"
  );
  Assert.equal(extractJSON("no json here"), null);
  Assert.equal(extractJSON("[1, 2]"), null, "Arrays are not answers");
});

add_task(function test_parse_choices() {
  for (const [reply, expected] of [
    ['{"answers":{"F1":"d"}}', 3],
    ['{"answers":{"f1":"D."}}', 3],
    ['{"F1":"Canberra"}', 3],
    ['{"answers":{"F1":4}}', 3],
    ['{"answers":{"F1":["d"]}}', 3],
  ]) {
    const parsed = parseQuizReply(reply, capitals);
    Assert.deepEqual(parsed.errors, [], `${reply} is valid`);
    Assert.equal(parsed.answers.F1, expected, `${reply} picks Canberra`);
  }
  const wrong = parseQuizReply('{"answers":{"F1":"z"}}', capitals);
  Assert.deepEqual(wrong.answers, {});
  Assert.ok(wrong.errors[0].startsWith("F1:"), "Unknown letters are errors");
  Assert.deepEqual(parseQuizReply("I don't know", capitals).errors, [
    "the reply has no JSON object",
  ]);
  Assert.deepEqual(parseQuizReply("{}", capitals).errors, ["F1: missing"]);

  const primes = question([
    { id: "F1", kind: "choices", options: ["9", "15", "2", "11", "17"] },
  ]);
  for (const reply of [
    '{"answers":{"F1":["c","d","e"]}}',
    '{"answers":{"F1":[2, 11, 17]}}',
    '{"answers":{"F1":"c, d, e"}}',
  ]) {
    Assert.deepEqual(
      parseQuizReply(reply, primes).answers.F1,
      [2, 3, 4],
      `${reply} picks the primes, by letter or by option text`
    );
  }
  Assert.ok(
    parseQuizReply('{"answers":{"F1":["c","q"]}}', primes).errors.length,
    "An unknown letter in a list is an error"
  );
});

add_task(function test_parse_other_fields() {
  const mixed = question(
    [
      { id: "F1", kind: "text", numeric: true },
      { id: "F2", kind: "essay" },
      { id: "F3", kind: "drop", group: "2", zone: false },
      { id: "F4", kind: "order", items: ["Moon", "Revolution", "Magna Carta"] },
      {
        id: "F5",
        kind: "points",
        label: "OU",
        max: 1,
        width: 600,
        height: 400,
      },
      {
        id: "F6",
        kind: "points",
        label: "Station",
        max: 0,
        width: 600,
        height: 400,
      },
      { id: "F7", kind: "select", options: ["Paris", "Ottawa"] },
    ],
    {
      groups: {
        2: [
          { choice: 1, text: "Danube" },
          { choice: 2, text: "Nile" },
        ],
      },
    }
  );
  const parsed = parseQuizReply(
    JSON.stringify({
      answers: {
        F1: 36,
        F2: "  Weather changes daily.  ",
        F3: "b",
        F4: ["c", "b", "a"],
        F5: [
          [322, 213],
          [1, 1],
        ],
        F6: [[700, -5], { x: 10, y: 20 }, "30, 40"],
        F7: "Ottawa",
      },
    }),
    mixed
  );
  Assert.deepEqual(parsed.errors, []);
  Assert.deepEqual(parsed.answers, {
    F1: "36",
    F2: "Weather changes daily.",
    F3: 2,
    F4: [2, 1, 0],
    F5: [[322, 213]],
    F6: [
      [600, 0],
      [10, 20],
      [30, 40],
    ],
    F7: 1,
  });
  const single = parseQuizReply('{"answers":{"F5":[322, 213]}}', mixed);
  Assert.deepEqual(single.answers.F5, [[322, 213]], "A single pair is a point");
  const order = parseQuizReply('{"answers":{"F4":["a","a","b"]}}', mixed);
  Assert.ok(
    order.errors.some(error => error.startsWith("F4:")),
    "Orders must list every item once"
  );

  Assert.deepEqual(
    describeAnswers(mixed, parsed.answers).map(item => item.text),
    [
      "36",
      "Weather changes daily.",
      "Nile",
      "Magna Carta → Revolution → Moon",
      "OU (322, 213)",
      "Station (600, 0), (10, 20), (30, 40)",
      "Ottawa",
    ]
  );
});

add_task(async function test_solve_retries_and_applies() {
  const prompts = [];
  const applied = [];
  const windowGlobal = {
    getActor() {
      return {
        async sendQuery(name, data) {
          applied.push({ name, data });
          return { results: { F1: true } };
        },
      };
    },
  };
  const replies = ['{"answers":{"F1":"z"}}', 'Here: {"answers":{"F1":"d"}}'];
  const outcome = await solveQuestion(
    { windowGlobal, question: capitals },
    {
      request: async (prompt, image) => {
        prompts.push({ prompt, image });
        return replies.shift();
      },
      window: null,
      signal: null,
    }
  );
  Assert.equal(prompts.length, 2, "An unusable reply is retried once");
  Assert.ok(
    prompts[1].prompt.includes("Your previous reply could not be used (F1:"),
    "The retry explains what was wrong"
  );
  Assert.equal(prompts[0].image, null, "Text questions send no image");
  Assert.deepEqual(applied, [
    {
      name: "NativeChatQuiz:Apply",
      data: { key: "question-1-2", answers: { F1: 3 } },
    },
  ]);
  Assert.deepEqual(outcome.answers, { F1: 3 });
  Assert.deepEqual(outcome.unfilled, []);

  const failing = await solveQuestion(
    { windowGlobal, question: capitals },
    { request: async () => "no idea", window: null, signal: null }
  );
  Assert.deepEqual(failing.answers, {});
  Assert.deepEqual(failing.unfilled, ["F1"], "Unanswered fields are reported");
  Assert.equal(applied.length, 1, "Nothing is filled without an answer");
});

add_task(async function test_models_without_images() {
  const pictured = question(
    [{ id: "F1", kind: "drop", group: "1", zone: true }],
    {
      qtype: "ddimageortext",
      groups: { 1: [{ choice: 1, text: "Volcano" }] },
      image: {
        rect: { x: 0, y: 0, width: 10, height: 10 },
        zones: [{}],
        grid: {},
      },
    }
  );
  const withoutPicture = buildQuizPrompt(pictured, { picture: false });
  Assert.ok(
    withoutPicture.includes("cannot be sent to you"),
    "The model is told that the picture is missing"
  );
  Assert.ok(
    !withoutPicture.includes("Drop zones are labelled"),
    "Picture labels are not described without a picture"
  );
  Assert.ok(
    buildQuizPrompt(pictured).includes("Drop zones are labelled"),
    "Pictures are described by default"
  );

  const requests = [];
  const outcome = await solveQuestion(
    {
      windowGlobal: {
        drawSnapshot() {
          throw new Error("No picture should be captured");
        },
        getActor: () => ({
          sendQuery: async () => ({ results: { F1: true } }),
        }),
      },
      question: pictured,
    },
    {
      request: async (prompt, image) => {
        requests.push({ prompt, image });
        return '{"answers":{"F1":"a"}}';
      },
      window: null,
      signal: null,
      images: false,
    }
  );
  Assert.equal(requests.length, 1);
  Assert.equal(requests[0].image, null, "No picture is sent");
  Assert.ok(requests[0].prompt.includes("cannot be sent to you"));
  Assert.deepEqual(outcome.unfilled, [], "The question is still answered");
});
