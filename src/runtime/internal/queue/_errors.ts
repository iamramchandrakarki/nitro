export class TaskRetryError extends Error {
  readonly retry = false;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TaskRetryError";
  }
}

export class TaskQueueCapabilityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TaskQueueCapabilityError";
  }
}
