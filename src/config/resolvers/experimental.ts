import type { NitroOptions } from "nitro/types";

export function resolveExperimentalOptions(options: NitroOptions): void {
  if (!options.experimental.taskQueue) {
    options.queue = false;
  }
}
