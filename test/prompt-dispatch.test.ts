import assert from "node:assert/strict";
import test from "node:test";
import {
  dispatchPaseoPrompt,
  isExtensionCommand,
  PromptAdmissionError,
} from "../extension/prompt-dispatch.ts";

const commands = () => [
  { name: "slow-mode", source: "extension" },
  { name: "review", source: "prompt" },
];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("recognizes exact extension commands using Pi's space-delimited parser", () => {
  const pi = { getCommands: commands, sendUserMessage() {} };
  for (const text of ["/slow-mode", "/slow-mode off"]) {
    assert.equal(isExtensionCommand(pi, text), true);
  }
  for (const text of ["/slow-mode-extra", "/slow-mode\toff", "/review", "plain text"]) {
    assert.equal(isExtensionCommand(pi, text), false);
  }
});

for (const delivery of [undefined, "steer", "followUp"] as const) {
  test(`awaits command outcome and streams notifications for ${delivery ?? "prompt"}`, async () => {
    const completion = deferred();
    const notices: unknown[] = [];
    let settled = false;
    const pi = {
      getCommands: commands,
      sendUserMessage() {
        throw new Error("commands must never become model input");
      },
      async dispatchExtensionCommand(name: string, args: string, options: any) {
        assert.equal(name, "slow-mode");
        assert.equal(args, " off\n literal ");
        assert.equal(
          options.allowDialogs,
          false,
          "remote commands cannot wait on invisible local dialogs",
        );
        options.onNotify("  Literal notice\n", "warning");
        await completion.promise;
        return { status: "completed" as const, notifications: [] };
      },
    };
    const message = "/slow-mode  off\n literal ";
    const pending = dispatchPaseoPrompt(
      pi,
      message,
      message,
      false,
      undefined,
      (text, type) => notices.push({ message: text, type }),
      delivery,
    ).then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    assert.equal(settled, false);
    assert.deepEqual(notices, [{ message: "  Literal notice\n", type: "warning" }]);
    completion.resolve();
    assert.deepEqual(await pending, { agentInvoked: false });
  });
}

test("Stop cancels a command wait without claiming work stopped", async () => {
  const controller = new AbortController();
  const completion = deferred();
  const notices: string[] = [];
  let notify!: (message: string, type: "info") => void;
  let workCompleted = false;
  const pi = {
    getCommands: commands,
    sendUserMessage() {
      assert.fail("must not submit model text");
    },
    async dispatchExtensionCommand(_name: string, _args: string, options: any) {
      notify = options.onNotify;
      await completion.promise;
      workCompleted = true;
      return { status: "completed" as const, notifications: [] };
    },
  };
  const pending = dispatchPaseoPrompt(
    pi,
    "/slow-mode",
    "/slow-mode",
    false,
    undefined,
    (text) => notices.push(text),
    undefined,
    controller.signal,
  );
  controller.abort();
  await assert.rejects(pending, /wait aborted.*may still be running/);
  assert.equal(workCompleted, false);
  notify("late command notice", "info");
  assert.deepEqual(notices, []);
  completion.resolve();
});

test("modern admission publishes started and suppresses handled prompts", async () => {
  const events: unknown[] = [];
  const pi = {
    getCommands: commands,
    events: { emit: (name: string, data: unknown) => events.push({ name, data }) },
    sendUserMessage() {
      assert.fail("must use admission API");
    },
    async submitUserMessage(_content: unknown, _options: unknown) {
      return { disposition: "started" as const };
    },
  };
  await dispatchPaseoPrompt(pi, "literal", "literal", false);
  assert.deepEqual(events, [{ name: "paseo:user-input", data: { text: "literal" } }]);

  events.length = 0;
  await dispatchPaseoPrompt(
    {
      ...pi,
      async submitUserMessage() {
        return { disposition: "handled" as const };
      },
    },
    "handled",
    "handled",
    false,
  );
  assert.deepEqual(events, []);

  await assert.rejects(
    dispatchPaseoPrompt(
      {
        ...pi,
        async submitUserMessage(): Promise<never> {
          throw new Error("rejected");
        },
      },
      "rejected",
      "rejected",
      false,
    ),
    PromptAdmissionError,
  );
  assert.deepEqual(events, []);
});

test("concurrent accepted submissions each publish their own prompt", async () => {
  const events: unknown[] = [];
  const pi = {
    getCommands: commands,
    events: { emit: (_name: string, data: unknown) => events.push(data) },
    sendUserMessage() {
      assert.fail("must use admission API");
    },
    async submitUserMessage() {
      return { disposition: "queued" as const };
    },
  };
  await Promise.all([
    dispatchPaseoPrompt(pi, "first", "first", false),
    dispatchPaseoPrompt(pi, "second", "second", false),
  ]);
  assert.deepEqual(events, [{ text: "first" }, { text: "second" }]);
});

test("template and slash-model routes publish while reload commands do not", async () => {
  const events: unknown[] = [];
  const pi = {
    getCommands: () => [
      { name: "review", source: "prompt" },
      { name: "remote-reload", source: "extension" },
    ],
    events: { emit: (_name: string, data: unknown) => events.push(data) },
    sendUserMessage() {},
    async dispatchExtensionCommand(_name: string, _args: string, options: any) {
      options.onNotify("reload notice", "info");
      return { status: "completed" as const, notifications: [] };
    },
  };
  await dispatchPaseoPrompt(pi, "/review", "/review", false);
  await dispatchPaseoPrompt(pi, "/template", "/template", false);
  await dispatchPaseoPrompt(pi, "/model gpt", "/model gpt", false);
  await dispatchPaseoPrompt(pi, "/remote-reload", "/remote-reload", false);
  assert.deepEqual(events, [{ text: "/review" }, { text: "/template" }, { text: "/model gpt" }]);
});

test("legacy sends publish on success and suppress publication on rejection", async () => {
  const events: unknown[] = [];
  const pi = {
    getCommands: commands,
    events: { emit: (_name: string, data: unknown) => events.push(data) },
    sendUserMessage() {},
  };
  await dispatchPaseoPrompt(pi, "void send", "void send", false);
  await dispatchPaseoPrompt(
    {
      ...pi,
      sendUserMessage() {
        return Promise.resolve();
      },
    },
    "async send",
    "async send",
    false,
  );
  assert.deepEqual(events, [{ text: "void send" }, { text: "async send" }]);

  let asyncError: unknown;
  await dispatchPaseoPrompt(
    {
      ...pi,
      sendUserMessage() {
        return Promise.reject(new Error("failed"));
      },
    },
    "failed send",
    "failed send",
    false,
    (error) => {
      asyncError = error;
    },
  );
  await Promise.resolve();
  assert.deepEqual(events, [{ text: "void send" }, { text: "async send" }]);
  assert.equal((asyncError as Error).message, "failed");

  await assert.rejects(
    dispatchPaseoPrompt(
      {
        ...pi,
        sendUserMessage() {
          throw new Error("sync failed");
        },
      },
      "sync failure",
      "sync failure",
      false,
    ),
    PromptAdmissionError,
  );
  assert.deepEqual(events, [{ text: "void send" }, { text: "async send" }]);

  await dispatchPaseoPrompt(
    { getCommands: commands, sendUserMessage() {} },
    "without event bus",
    "without event bus",
    false,
  );
});

test("legacy prompts retain expansion without an admission receipt", async () => {
  const completion = deferred();
  let options: unknown;
  const pi = {
    getCommands: commands,
    sendUserMessage(_content: unknown, received: unknown) {
      options = received;
      return completion.promise;
    },
  };
  assert.deepEqual(await dispatchPaseoPrompt(pi, "/review", "/review", true), {});
  assert.deepEqual(options, { deliverAs: "followUp", expandPromptTemplates: true });
  completion.resolve();
});

for (const disposition of ["handled", "queued", "started"] as const) {
  test(`ordinary prompt waits for real ${disposition} admission`, async () => {
    const gate = deferred();
    let settled = false;
    const pi = {
      getCommands: commands,
      sendUserMessage() {
        assert.fail("must use admission API");
      },
      async submitUserMessage() {
        await gate.promise;
        return { disposition };
      },
    };
    const pending = dispatchPaseoPrompt(pi, "literal", "literal", false).then((value) => {
      settled = true;
      return value;
    });
    await Promise.resolve();
    assert.equal(settled, false);
    gate.resolve();
    assert.deepEqual(await pending, { agentInvoked: disposition !== "handled" });
  });
}

test("sync failures and invalid receipts reject before admission", async () => {
  const syncFailure = new Error("request was aborted before sending");
  const syncPi = {
    getCommands: commands,
    sendUserMessage() {},
    submitUserMessage() {
      throw syncFailure;
    },
  };
  await assert.rejects(dispatchPaseoPrompt(syncPi, "literal", "literal", false), (error) => {
    assert.ok(error instanceof PromptAdmissionError);
    assert.equal(error.cause, syncFailure);
    return true;
  });

  const invalidPi = {
    getCommands: commands,
    sendUserMessage() {},
    async submitUserMessage() {
      return {} as any;
    },
  };
  await assert.rejects(
    dispatchPaseoPrompt(invalidPi, "literal", "literal", false),
    PromptAdmissionError,
  );
});

test("legacy async failures after send remain non-retryable", async () => {
  const failure = new Error("accepted model work failed");
  let observed: unknown;
  const pi = {
    getCommands: commands,
    sendUserMessage() {
      return Promise.reject(failure);
    },
  };
  assert.deepEqual(
    await dispatchPaseoPrompt(pi, "literal", "literal", false, (error) => {
      observed = error;
    }),
    {},
  );
  await Promise.resolve();
  assert.equal(observed, failure);
});

test("asynchronous pre-admission rejection remains a recoverable admission failure", async () => {
  const failure = new Error("authentication unavailable");
  const pi = {
    getCommands: commands,
    sendUserMessage() {
      assert.fail("must not fall back after a real rejection");
    },
    async submitUserMessage(): Promise<never> {
      throw failure;
    },
  };
  await assert.rejects(dispatchPaseoPrompt(pi, "literal", "literal", false), (error) => {
    assert.ok(error instanceof PromptAdmissionError);
    assert.equal(error.cause, failure);
    return true;
  });
});

test("ordinary queued messages preserve their delivery options", async () => {
  for (const delivery of ["steer", "followUp"] as const) {
    let options: unknown;
    const pi = {
      getCommands: commands,
      sendUserMessage(_content: unknown, received: unknown) {
        options = received;
      },
    };
    await dispatchPaseoPrompt(pi, "literal", "literal", false, undefined, undefined, delivery);
    assert.deepEqual(options, { deliverAs: delivery });
  }
});

test("reports real failed and vanished commands without silently submitting them", async () => {
  const pi = {
    getCommands: commands,
    sendUserMessage() {
      throw new Error("must not submit");
    },
    async dispatchExtensionCommand() {
      return {
        status: "failed" as const,
        error: { message: "literal failure\n  detail" },
        notifications: [],
      };
    },
  };
  await assert.rejects(dispatchPaseoPrompt(pi, "/slow-mode", "/slow-mode", false), {
    message: "literal failure\n  detail",
  });
  await assert.rejects(
    dispatchPaseoPrompt(
      {
        ...pi,
        dispatchExtensionCommand: async () => ({
          status: "not_found" as const,
          notifications: [],
        }),
      },
      "/slow-mode",
      "/slow-mode",
      false,
    ),
    /no longer available/,
  );
});

test("unpatched runtimes and command attachments fail explicitly", async () => {
  const pi = {
    getCommands: commands,
    sendUserMessage() {
      throw new Error("must not submit");
    },
  };
  await assert.rejects(
    dispatchPaseoPrompt(pi, "/slow-mode", "/slow-mode", false),
    /cannot report extension command outcomes/,
  );
  await assert.rejects(
    dispatchPaseoPrompt(pi, [{ type: "image", data: "a" }], "/slow-mode", false),
    /do not accept image attachments/,
  );
});
