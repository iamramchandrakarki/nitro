import "#nitro/virtual/polyfills";
import { useNitroApp } from "nitro/app";
export { probe } from "./exporters/tracer.ts";

export const app = useNitroApp();

export default { fetch: app.fetch };
