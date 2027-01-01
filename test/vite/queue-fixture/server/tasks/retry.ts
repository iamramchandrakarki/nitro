import { appendFile } from "node:fs/promises";
import { defineTask } from "nitro/task";

export default defineTask({
  async run({ context, payload }) {
    const { attempt, id, maxAttempts } = context.taskQueue!;
    await appendFile(process.env.NITRO_TEST_QUEUE_LOG!, `${id}:${attempt}\n`);
    if (attempt === 1) throw new Error("test transient task failure");
    return { result: { value: payload.value, attempt, maxAttempts } };
  },
});
