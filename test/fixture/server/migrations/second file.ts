import { globSideEffects } from "../_import-glob/state.ts";

globSideEffects.push("second file");

export const value = "second";
export default "second file default";
