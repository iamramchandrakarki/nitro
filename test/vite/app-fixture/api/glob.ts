import { loaded } from "../state.ts";

const lazy = import.meta.glob("../migrations/lazy.ts", { import: "value" });
const eager = import.meta.glob("/migrations/eager.ts", { eager: true, import: "default" });
const aliased = import.meta.glob("#native-glob/eager.ts", { eager: true, import: "default" });
const raw = import.meta.glob("./native.md", {
  eager: true,
  query: "?raw",
  import: "default",
});

export default async () => {
  const before = [...loaded];
  const named = await lazy["../migrations/lazy.ts"]();
  return { before, after: loaded, named, eager, aliased, raw };
};
